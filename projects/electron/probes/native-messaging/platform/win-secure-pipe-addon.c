#define NAPI_VERSION 8
#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN

#include <node_api.h>
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_CONNECTIONS 128
#define PIPE_BUFFER_SIZE 65536
#define READ_CHUNK_SIZE 65536

typedef enum {
  EVT_CONNECT = 1,
  EVT_DATA = 2,
  EVT_CLOSE = 3
} PipeEventKind;

typedef struct {
  PipeEventKind kind;
  uint32_t conn_id;
  uint8_t* data;
  size_t length;
} PipeEvent;

typedef struct WriteNode {
  uint8_t* data;
  size_t length;
  struct WriteNode* next;
} WriteNode;

typedef struct SecurePipeServer SecurePipeServer;

typedef struct {
  uint32_t conn_id;
  HANDLE pipe_handle;
  HANDLE reader_thread;
  HANDLE writer_thread;
  HANDLE write_wake_event;
  CRITICAL_SECTION write_lock;
  WriteNode* write_head;
  WriteNode* write_tail;
  BOOL write_lock_init;
  volatile LONG closed;
  SecurePipeServer* server;
} ClientSlot;

struct SecurePipeServer {
  wchar_t pipe_name[512];
  wchar_t sddl_str[512];
  PSECURITY_DESCRIPTOR sd;
  HANDLE stop_event;
  HANDLE accept_thread;
  HANDLE first_pipe;
  napi_threadsafe_function tsfn;
  CRITICAL_SECTION lock;
  ClientSlot* slots[MAX_CONNECTIONS];
  uint32_t next_conn_id;
  volatile LONG stopping;
  volatile LONG closed;
};

static BOOL get_current_user_sid_string(LPWSTR* out_sid_str) {
  HANDLE token = NULL;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) {
    return FALSE;
  }
  DWORD needed = 0;
  GetTokenInformation(token, TokenUser, NULL, 0, &needed);
  if (needed == 0) {
    CloseHandle(token);
    return FALSE;
  }
  TOKEN_USER* user = (TOKEN_USER*)malloc(needed);
  if (user == NULL) {
    CloseHandle(token);
    return FALSE;
  }
  BOOL ok = GetTokenInformation(token, TokenUser, user, needed, &needed);
  CloseHandle(token);
  if (!ok) {
    free(user);
    return FALSE;
  }
  ok = ConvertSidToStringSidW(user->User.Sid, out_sid_str);
  free(user);
  return ok;
}

static HANDLE create_secure_pipe_instance(SecurePipeServer* srv, BOOL is_first) {
  SECURITY_ATTRIBUTES sa;
  ZeroMemory(&sa, sizeof(sa));
  sa.nLength = sizeof(sa);
  sa.lpSecurityDescriptor = srv->sd;
  sa.bInheritHandle = FALSE;

  DWORD open_mode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED;
  if (is_first) {
    open_mode |= FILE_FLAG_FIRST_PIPE_INSTANCE;
  }
  DWORD pipe_mode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;

  return CreateNamedPipeW(
    srv->pipe_name,
    open_mode,
    pipe_mode,
    PIPE_UNLIMITED_INSTANCES,
    PIPE_BUFFER_SIZE,
    PIPE_BUFFER_SIZE,
    0,
    &sa
  );
}

static void free_write_queue(ClientSlot* slot) {
  WriteNode* cur = slot->write_head;
  slot->write_head = NULL;
  slot->write_tail = NULL;
  while (cur != NULL) {
    WriteNode* next = cur->next;
    free(cur->data);
    free(cur);
    cur = next;
  }
}

static void post_event(SecurePipeServer* srv, PipeEventKind kind, uint32_t conn_id, const uint8_t* data, size_t len) {
  if (InterlockedCompareExchange(&srv->closed, 0, 0) != 0) {
    return;
  }
  PipeEvent* evt = (PipeEvent*)malloc(sizeof(PipeEvent));
  if (evt == NULL) {
    return;
  }
  evt->kind = kind;
  evt->conn_id = conn_id;
  evt->data = NULL;
  evt->length = 0;
  if (data != NULL && len > 0) {
    evt->data = (uint8_t*)malloc(len);
    if (evt->data == NULL) {
      free(evt);
      return;
    }
    memcpy(evt->data, data, len);
    evt->length = len;
  }
  napi_status st = napi_call_threadsafe_function(srv->tsfn, evt, napi_tsfn_blocking);
  if (st != napi_ok) {
    if (evt->data != NULL) {
      free(evt->data);
    }
    free(evt);
  }
}

static void call_js_callback(napi_env env, napi_value js_cb, void* context, void* data) {
  (void)context;
  PipeEvent* evt = (PipeEvent*)data;
  if (evt == NULL) {
    return;
  }
  if (env != NULL && js_cb != NULL) {
    napi_value undefined_val;
    napi_get_undefined(env, &undefined_val);

    napi_value kind_val;
    const char* kind_str = evt->kind == EVT_CONNECT ? "connect" : (evt->kind == EVT_DATA ? "data" : "close");
    napi_create_string_utf8(env, kind_str, NAPI_AUTO_LENGTH, &kind_val);

    napi_value conn_id_val;
    napi_create_uint32(env, evt->conn_id, &conn_id_val);

    napi_value payload_val;
    if (evt->data != NULL && evt->length > 0) {
      void* buf_data = NULL;
      napi_create_buffer_copy(env, evt->length, evt->data, &buf_data, &payload_val);
    } else {
      napi_get_undefined(env, &payload_val);
    }

    napi_value argv[3] = { kind_val, conn_id_val, payload_val };
    napi_call_function(env, undefined_val, js_cb, 3, argv, NULL);
  }
  if (evt->data != NULL) {
    free(evt->data);
  }
  free(evt);
}

static DWORD WINAPI client_writer_thread(LPVOID param) {
  ClientSlot* slot = (ClientSlot*)param;
  SecurePipeServer* srv = slot->server;
  HANDLE io_event = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (io_event == NULL) {
    return 1;
  }

  HANDLE wake_handles[2] = { slot->write_wake_event, srv->stop_event };
  HANDLE io_handles[2] = { io_event, srv->stop_event };

  while (InterlockedCompareExchange(&srv->stopping, 0, 0) == 0 &&
         InterlockedCompareExchange(&slot->closed, 0, 0) == 0) {
    WriteNode* node = NULL;
    EnterCriticalSection(&slot->write_lock);
    if (slot->write_head != NULL) {
      node = slot->write_head;
      slot->write_head = node->next;
      if (slot->write_head == NULL) {
        slot->write_tail = NULL;
      }
    } else {
      ResetEvent(slot->write_wake_event);
    }
    LeaveCriticalSection(&slot->write_lock);

    if (node == NULL) {
      DWORD waited = WaitForMultipleObjects(2, wake_handles, FALSE, INFINITE);
      if (waited != WAIT_OBJECT_0) {
        break;
      }
      continue;
    }

    const uint8_t* ptr = node->data;
    size_t remaining = node->length;
    BOOL write_ok = TRUE;

    while (remaining > 0 &&
           InterlockedCompareExchange(&srv->stopping, 0, 0) == 0 &&
           InterlockedCompareExchange(&slot->closed, 0, 0) == 0) {
      ResetEvent(io_event);
      OVERLAPPED ov;
      ZeroMemory(&ov, sizeof(ov));
      ov.hEvent = io_event;

      DWORD chunk = remaining > PIPE_BUFFER_SIZE ? PIPE_BUFFER_SIZE : (DWORD)remaining;
      DWORD written = 0;
      BOOL ok = WriteFile(slot->pipe_handle, ptr, chunk, &written, &ov);
      if (!ok) {
        DWORD err = GetLastError();
        if (err == ERROR_IO_PENDING) {
          DWORD waited = WaitForMultipleObjects(2, io_handles, FALSE, INFINITE);
          if (waited == WAIT_OBJECT_0) {
            if (!GetOverlappedResult(slot->pipe_handle, &ov, &written, FALSE)) {
              write_ok = FALSE;
              break;
            }
          } else {
            CancelIoEx(slot->pipe_handle, &ov);
            DWORD cancelled_written = 0;
            GetOverlappedResult(slot->pipe_handle, &ov, &cancelled_written, TRUE);
            write_ok = FALSE;
            break;
          }
        } else {
          write_ok = FALSE;
          break;
        }
      }
      if (written == 0) {
        write_ok = FALSE;
        break;
      }
      ptr += written;
      remaining -= written;
    }

    free(node->data);
    free(node);

    if (!write_ok) {
      InterlockedExchange(&slot->closed, 1);
      CancelIoEx(slot->pipe_handle, NULL);
      break;
    }
  }

  CloseHandle(io_event);
  return 0;
}

static DWORD WINAPI client_reader_thread(LPVOID param) {
  ClientSlot* slot = (ClientSlot*)param;
  SecurePipeServer* srv = slot->server;
  HANDLE read_event = CreateEventW(NULL, TRUE, FALSE, NULL);
  uint8_t* buf = (uint8_t*)malloc(READ_CHUNK_SIZE);

  if (read_event != NULL && buf != NULL) {
    HANDLE wait_handles[2] = { read_event, srv->stop_event };
    while (InterlockedCompareExchange(&srv->stopping, 0, 0) == 0 &&
           InterlockedCompareExchange(&slot->closed, 0, 0) == 0) {
      ResetEvent(read_event);
      OVERLAPPED ov;
      ZeroMemory(&ov, sizeof(ov));
      ov.hEvent = read_event;

      DWORD bytes_read = 0;
      BOOL ok = ReadFile(slot->pipe_handle, buf, READ_CHUNK_SIZE, &bytes_read, &ov);
      if (!ok) {
        DWORD err = GetLastError();
        if (err == ERROR_IO_PENDING) {
          DWORD waited = WaitForMultipleObjects(2, wait_handles, FALSE, INFINITE);
          if (waited == WAIT_OBJECT_0) {
            if (!GetOverlappedResult(slot->pipe_handle, &ov, &bytes_read, FALSE)) {
              break;
            }
          } else {
            CancelIoEx(slot->pipe_handle, &ov);
            DWORD cancelled_read = 0;
            GetOverlappedResult(slot->pipe_handle, &ov, &cancelled_read, TRUE);
            break;
          }
        } else {
          break;
        }
      }
      if (bytes_read == 0) {
        break;
      }
      post_event(srv, EVT_DATA, slot->conn_id, buf, bytes_read);
    }
  }

  if (buf != NULL) {
    free(buf);
  }
  if (read_event != NULL) {
    CloseHandle(read_event);
  }

  InterlockedExchange(&slot->closed, 1);
  if (slot->write_wake_event != NULL) {
    SetEvent(slot->write_wake_event);
  }
  if (slot->pipe_handle != INVALID_HANDLE_VALUE) {
    CancelIoEx(slot->pipe_handle, NULL);
  }
  if (slot->writer_thread != NULL) {
    WaitForSingleObject(slot->writer_thread, 2000);
  }

  EnterCriticalSection(&slot->write_lock);
  free_write_queue(slot);
  if (slot->pipe_handle != INVALID_HANDLE_VALUE) {
    DisconnectNamedPipe(slot->pipe_handle);
    CloseHandle(slot->pipe_handle);
    slot->pipe_handle = INVALID_HANDLE_VALUE;
  }
  LeaveCriticalSection(&slot->write_lock);

  post_event(srv, EVT_CLOSE, slot->conn_id, NULL, 0);
  return 0;
}

static void destroy_reapable_slot(ClientSlot* slot) {
  if (slot->reader_thread != NULL) {
    CloseHandle(slot->reader_thread);
  }
  if (slot->writer_thread != NULL) {
    CloseHandle(slot->writer_thread);
  }
  if (slot->write_wake_event != NULL) {
    CloseHandle(slot->write_wake_event);
  }
  if (slot->write_lock_init) {
    free_write_queue(slot);
    DeleteCriticalSection(&slot->write_lock);
  }
  free(slot);
}

static DWORD WINAPI accept_loop_thread(LPVOID param) {
  SecurePipeServer* srv = (SecurePipeServer*)param;
  HANDLE connect_event = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (connect_event == NULL) {
    return 1;
  }

  HANDLE wait_handles[2] = { connect_event, srv->stop_event };
  HANDLE pending_pipe = srv->first_pipe;
  srv->first_pipe = INVALID_HANDLE_VALUE;

  while (InterlockedCompareExchange(&srv->stopping, 0, 0) == 0) {
    if (pending_pipe == INVALID_HANDLE_VALUE) {
      pending_pipe = create_secure_pipe_instance(srv, FALSE);
      if (pending_pipe == INVALID_HANDLE_VALUE) {
        Sleep(20);
        continue;
      }
    }

    ResetEvent(connect_event);
    OVERLAPPED ov;
    ZeroMemory(&ov, sizeof(ov));
    ov.hEvent = connect_event;

    BOOL connected = ConnectNamedPipe(pending_pipe, &ov);
    if (!connected) {
      DWORD err = GetLastError();
      if (err == ERROR_PIPE_CONNECTED) {
        connected = TRUE;
      } else if (err == ERROR_IO_PENDING) {
        DWORD waited = WaitForMultipleObjects(2, wait_handles, FALSE, INFINITE);
        if (waited == WAIT_OBJECT_0) {
          DWORD dummy = 0;
          connected = GetOverlappedResult(pending_pipe, &ov, &dummy, FALSE);
        } else {
          CancelIoEx(pending_pipe, &ov);
          DWORD cancelled_dummy = 0;
          GetOverlappedResult(pending_pipe, &ov, &cancelled_dummy, TRUE);
          CloseHandle(pending_pipe);
          pending_pipe = INVALID_HANDLE_VALUE;
          break;
        }
      } else {
        CloseHandle(pending_pipe);
        pending_pipe = INVALID_HANDLE_VALUE;
        continue;
      }
    }

    if (!connected) {
      CloseHandle(pending_pipe);
      pending_pipe = INVALID_HANDLE_VALUE;
      continue;
    }

    HANDLE client_pipe = pending_pipe;
    pending_pipe = create_secure_pipe_instance(srv, FALSE);

    ClientSlot* slot = (ClientSlot*)calloc(1, sizeof(ClientSlot));
    if (slot == NULL) {
      DisconnectNamedPipe(client_pipe);
      CloseHandle(client_pipe);
      continue;
    }
    InitializeCriticalSection(&slot->write_lock);
    slot->write_lock_init = TRUE;
    slot->write_wake_event = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (slot->write_wake_event == NULL) {
      DisconnectNamedPipe(client_pipe);
      CloseHandle(client_pipe);
      destroy_reapable_slot(slot);
      continue;
    }
    slot->pipe_handle = client_pipe;
    slot->server = srv;

    BOOL registered = FALSE;
    EnterCriticalSection(&srv->lock);
    for (int i = 0; i < MAX_CONNECTIONS; ++i) {
      if (srv->slots[i] != NULL && InterlockedCompareExchange(&srv->slots[i]->closed, 0, 0) != 0) {
        if (srv->slots[i]->reader_thread != NULL &&
            WaitForSingleObject(srv->slots[i]->reader_thread, 0) == WAIT_OBJECT_0) {
          destroy_reapable_slot(srv->slots[i]);
          srv->slots[i] = NULL;
        }
      }
      if (srv->slots[i] == NULL) {
        slot->conn_id = ++srv->next_conn_id;
        srv->slots[i] = slot;
        registered = TRUE;
        break;
      }
    }
    LeaveCriticalSection(&srv->lock);

    if (!registered) {
      DisconnectNamedPipe(client_pipe);
      CloseHandle(client_pipe);
      destroy_reapable_slot(slot);
      continue;
    }

    post_event(srv, EVT_CONNECT, slot->conn_id, NULL, 0);
    slot->writer_thread = CreateThread(NULL, 0, client_writer_thread, slot, 0, NULL);
    slot->reader_thread = CreateThread(NULL, 0, client_reader_thread, slot, 0, NULL);
    if (slot->writer_thread == NULL || slot->reader_thread == NULL) {
      InterlockedExchange(&slot->closed, 1);
      SetEvent(slot->write_wake_event);
      CancelIoEx(client_pipe, NULL);
      if (slot->writer_thread != NULL) {
        WaitForSingleObject(slot->writer_thread, 2000);
      }
      if (slot->reader_thread != NULL) {
        WaitForSingleObject(slot->reader_thread, 2000);
      }
      EnterCriticalSection(&slot->write_lock);
      if (slot->pipe_handle != INVALID_HANDLE_VALUE) {
        DisconnectNamedPipe(slot->pipe_handle);
        CloseHandle(slot->pipe_handle);
        slot->pipe_handle = INVALID_HANDLE_VALUE;
      }
      LeaveCriticalSection(&slot->write_lock);
      post_event(srv, EVT_CLOSE, slot->conn_id, NULL, 0);
    }
  }

  if (pending_pipe != INVALID_HANDLE_VALUE) {
    CloseHandle(pending_pipe);
  }
  CloseHandle(connect_event);
  return 0;
}

static void shutdown_server(SecurePipeServer* srv) {
  if (srv == NULL) {
    return;
  }
  if (InterlockedExchange(&srv->stopping, 1) != 0) {
    return;
  }

  if (srv->stop_event != NULL) {
    SetEvent(srv->stop_event);
  }

  if (srv->accept_thread != NULL) {
    WaitForSingleObject(srv->accept_thread, 5000);
    CloseHandle(srv->accept_thread);
    srv->accept_thread = NULL;
  }

  if (srv->first_pipe != INVALID_HANDLE_VALUE) {
    CloseHandle(srv->first_pipe);
    srv->first_pipe = INVALID_HANDLE_VALUE;
  }

  EnterCriticalSection(&srv->lock);
  for (int i = 0; i < MAX_CONNECTIONS; ++i) {
    ClientSlot* slot = srv->slots[i];
    if (slot != NULL) {
      InterlockedExchange(&slot->closed, 1);
      if (slot->write_wake_event != NULL) {
        SetEvent(slot->write_wake_event);
      }
      EnterCriticalSection(&slot->write_lock);
      if (slot->pipe_handle != INVALID_HANDLE_VALUE) {
        CancelIoEx(slot->pipe_handle, NULL);
      }
      LeaveCriticalSection(&slot->write_lock);
    }
  }
  LeaveCriticalSection(&srv->lock);

  for (int i = 0; i < MAX_CONNECTIONS; ++i) {
    ClientSlot* slot = srv->slots[i];
    if (slot != NULL) {
      if (slot->reader_thread != NULL) {
        WaitForSingleObject(slot->reader_thread, 5000);
      }
      if (slot->writer_thread != NULL) {
        WaitForSingleObject(slot->writer_thread, 5000);
      }
      if (slot->pipe_handle != INVALID_HANDLE_VALUE) {
        DisconnectNamedPipe(slot->pipe_handle);
        CloseHandle(slot->pipe_handle);
        slot->pipe_handle = INVALID_HANDLE_VALUE;
      }
      destroy_reapable_slot(slot);
      srv->slots[i] = NULL;
    }
  }

  InterlockedExchange(&srv->closed, 1);
  if (srv->tsfn != NULL) {
    napi_release_threadsafe_function(srv->tsfn, napi_tsfn_abort);
    srv->tsfn = NULL;
  }
  if (srv->stop_event != NULL) {
    CloseHandle(srv->stop_event);
    srv->stop_event = NULL;
  }
  if (srv->sd != NULL) {
    LocalFree(srv->sd);
    srv->sd = NULL;
  }
}

static void finalize_server(napi_env env, void* finalize_data, void* finalize_hint) {
  (void)env;
  (void)finalize_hint;
  SecurePipeServer* srv = (SecurePipeServer*)finalize_data;
  if (srv != NULL) {
    shutdown_server(srv);
    DeleteCriticalSection(&srv->lock);
    free(srv);
  }
}

static napi_value js_send(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  void* data = NULL;
  napi_get_cb_info(env, info, &argc, argv, NULL, &data);
  SecurePipeServer* srv = (SecurePipeServer*)data;

  if (srv == NULL || argc < 2) {
    napi_throw_error(env, "EINVAL", "send(connId, buffer) requires 2 arguments");
    return NULL;
  }

  uint32_t conn_id = 0;
  if (napi_get_value_uint32(env, argv[0], &conn_id) != napi_ok) {
    napi_throw_type_error(env, "EINVAL", "connId must be a uint32");
    return NULL;
  }

  void* buf_ptr = NULL;
  size_t buf_len = 0;
  if (napi_get_buffer_info(env, argv[1], &buf_ptr, &buf_len) != napi_ok) {
    napi_throw_type_error(env, "EINVAL", "data must be a Buffer");
    return NULL;
  }

  BOOL ok = FALSE;
  EnterCriticalSection(&srv->lock);
  ClientSlot* target = NULL;
  for (int i = 0; i < MAX_CONNECTIONS; ++i) {
    if (srv->slots[i] != NULL && srv->slots[i]->conn_id == conn_id &&
        InterlockedCompareExchange(&srv->slots[i]->closed, 0, 0) == 0) {
      target = srv->slots[i];
      break;
    }
  }
  if (target != NULL && buf_len > 0) {
    WriteNode* node = (WriteNode*)malloc(sizeof(WriteNode));
    uint8_t* copy = (uint8_t*)malloc(buf_len);
    if (node != NULL && copy != NULL) {
      memcpy(copy, buf_ptr, buf_len);
      node->data = copy;
      node->length = buf_len;
      node->next = NULL;

      EnterCriticalSection(&target->write_lock);
      if (InterlockedCompareExchange(&target->closed, 0, 0) == 0) {
        if (target->write_tail == NULL) {
          target->write_head = node;
          target->write_tail = node;
        } else {
          target->write_tail->next = node;
          target->write_tail = node;
        }
        SetEvent(target->write_wake_event);
        ok = TRUE;
      } else {
        free(copy);
        free(node);
      }
      LeaveCriticalSection(&target->write_lock);
    } else {
      free(copy);
      free(node);
    }
  }
  LeaveCriticalSection(&srv->lock);

  napi_value result;
  napi_get_boolean(env, ok ? true : false, &result);
  return result;
}

static napi_value js_close(napi_env env, napi_callback_info info) {
  void* data = NULL;
  napi_get_cb_info(env, info, NULL, NULL, NULL, &data);
  SecurePipeServer* srv = (SecurePipeServer*)data;
  if (srv != NULL) {
    shutdown_server(srv);
  }
  napi_value undefined_val;
  napi_get_undefined(env, &undefined_val);
  return undefined_val;
}

static napi_value js_create_server(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 2) {
    napi_throw_error(env, "EINVAL", "createSecurePipeServer(pipeName, onEvent) requires 2 arguments");
    return NULL;
  }

  size_t name_len = 0;
  char name_utf8[512];
  if (napi_get_value_string_utf8(env, argv[0], name_utf8, sizeof(name_utf8), &name_len) != napi_ok) {
    napi_throw_type_error(env, "EINVAL", "pipeName must be a string");
    return NULL;
  }

  SecurePipeServer* srv = (SecurePipeServer*)calloc(1, sizeof(SecurePipeServer));
  if (srv == NULL) {
    napi_throw_error(env, "ENOMEM", "Out of memory");
    return NULL;
  }
  srv->first_pipe = INVALID_HANDLE_VALUE;
  InitializeCriticalSection(&srv->lock);

  MultiByteToWideChar(CP_UTF8, 0, name_utf8, -1, srv->pipe_name, 512);

  LPWSTR user_sid = NULL;
  if (!get_current_user_sid_string(&user_sid)) {
    DeleteCriticalSection(&srv->lock);
    free(srv);
    napi_throw_error(env, "EACCES", "Failed to query current Windows user SID");
    return NULL;
  }

  wchar_t dacl_sddl[256];
  _snwprintf(dacl_sddl, 256, L"D:P(A;;GA;;;%ls)", user_sid);
  dacl_sddl[255] = L'\0';
  LocalFree(user_sid);

  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(
        dacl_sddl, SDDL_REVISION_1, &srv->sd, NULL)) {
    DeleteCriticalSection(&srv->lock);
    free(srv);
    napi_throw_error(env, "EACCES", "Failed to build Protected Current-User-Only security descriptor");
    return NULL;
  }

  srv->first_pipe = create_secure_pipe_instance(srv, TRUE);
  if (srv->first_pipe == INVALID_HANDLE_VALUE) {
    DWORD err = GetLastError();
    LocalFree(srv->sd);
    DeleteCriticalSection(&srv->lock);
    free(srv);
    char msg[128];
    snprintf(msg, sizeof(msg), "CreateNamedPipeW failed with Win32 error %lu", (unsigned long)err);
    napi_throw_error(env, "EADDRINUSE", msg);
    return NULL;
  }

  PSECURITY_DESCRIPTOR actual_sd = NULL;
  LPWSTR actual_sddl = NULL;
  if (GetSecurityInfo(
        srv->first_pipe,
        SE_KERNEL_OBJECT,
        OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
        NULL,
        NULL,
        NULL,
        NULL,
        &actual_sd) == ERROR_SUCCESS) {
    if (ConvertSecurityDescriptorToStringSecurityDescriptorW(
          actual_sd,
          SDDL_REVISION_1,
          OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
          &actual_sddl,
          NULL)) {
      wcsncpy(srv->sddl_str, actual_sddl, 511);
      srv->sddl_str[511] = L'\0';
      LocalFree(actual_sddl);
    }
    LocalFree(actual_sd);
  }

  srv->stop_event = CreateEventW(NULL, TRUE, FALSE, NULL);
  napi_value resource_name;
  napi_create_string_utf8(env, "scwc-win-secure-pipe", NAPI_AUTO_LENGTH, &resource_name);
  if (napi_create_threadsafe_function(
        env,
        argv[1],
        NULL,
        resource_name,
        0,
        1,
        NULL,
        NULL,
        srv,
        call_js_callback,
        &srv->tsfn) != napi_ok) {
    CloseHandle(srv->stop_event);
    CloseHandle(srv->first_pipe);
    LocalFree(srv->sd);
    DeleteCriticalSection(&srv->lock);
    free(srv);
    napi_throw_error(env, "EINTERNAL", "Failed to create napi_threadsafe_function");
    return NULL;
  }

  srv->accept_thread = CreateThread(NULL, 0, accept_loop_thread, srv, 0, NULL);
  if (srv->accept_thread == NULL) {
    shutdown_server(srv);
    DeleteCriticalSection(&srv->lock);
    free(srv);
    napi_throw_error(env, "EINTERNAL", "Failed to start accept thread");
    return NULL;
  }

  napi_value obj;
  napi_create_object(env, &obj);
  napi_wrap(env, obj, srv, finalize_server, NULL, NULL);

  napi_value send_fn;
  napi_create_function(env, "send", NAPI_AUTO_LENGTH, js_send, srv, &send_fn);
  napi_set_named_property(env, obj, "send", send_fn);

  napi_value close_fn;
  napi_create_function(env, "close", NAPI_AUTO_LENGTH, js_close, srv, &close_fn);
  napi_set_named_property(env, obj, "close", close_fn);

  char sddl_utf8[512] = "";
  WideCharToMultiByte(CP_UTF8, 0, srv->sddl_str, -1, sddl_utf8, sizeof(sddl_utf8), NULL, NULL);
  napi_value sddl_val;
  napi_create_string_utf8(env, sddl_utf8, NAPI_AUTO_LENGTH, &sddl_val);
  napi_set_named_property(env, obj, "sddl", sddl_val);

  return obj;
}

static napi_value init_module(napi_env env, napi_value exports) {
  napi_value fn;
  napi_create_function(env, "createSecurePipeServer", NAPI_AUTO_LENGTH, js_create_server, NULL, &fn);
  napi_set_named_property(env, exports, "createSecurePipeServer", fn);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init_module)
