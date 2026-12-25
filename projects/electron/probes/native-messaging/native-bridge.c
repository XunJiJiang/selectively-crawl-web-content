#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN

#include <windows.h>
#include <aclapi.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_HOST_TO_EXT_BYTES (1024u * 1024u)
#define MAX_EXT_TO_HOST_BYTES (64u * 1024u * 1024u)

static const char APP_NOT_RUNNING_JSON[] =
  "{\"type\":\"bridge_error\",\"status\":\"error\",\"error\":{\"code\":\"APP_NOT_RUNNING\",\"message\":\"SCWC desktop application is not running.\"}}";

static const char IPC_DISCONNECTED_JSON[] =
  "{\"type\":\"bridge_error\",\"status\":\"error\",\"error\":{\"code\":\"IPC_DISCONNECTED\",\"message\":\"SCWC desktop IPC host disconnected.\"}}";

static const char INVALID_FRAME_JSON[] =
  "{\"type\":\"bridge_error\",\"status\":\"error\",\"error\":{\"code\":\"INVALID_FRAME\",\"message\":\"Host-to-extension frame declared zero length.\"}}";

static const char FRAME_TOO_LARGE_JSON[] =
  "{\"type\":\"bridge_error\",\"status\":\"error\",\"error\":{\"code\":\"FRAME_TOO_LARGE\",\"message\":\"Host-to-extension frame exceeded 1 MiB Native Messaging limit.\"}}";

typedef struct {
  HANDLE pipe_handle;
  HANDLE h_stdin;
  HANDLE h_stdout;
  CRITICAL_SECTION stdout_lock;
  volatile LONG stop_flag;
} BridgeContext;

static BOOL write_all_sync(HANDLE h, const uint8_t* data, uint32_t len) {
  uint32_t offset = 0;
  while (offset < len) {
    DWORD written = 0;
    if (!WriteFile(h, data + offset, len - offset, &written, NULL) || written == 0) {
      return FALSE;
    }
    offset += (uint32_t)written;
  }
  return TRUE;
}

static BOOL read_exact_sync(HANDLE h, uint8_t* buf, uint32_t len) {
  uint32_t offset = 0;
  while (offset < len) {
    DWORD got = 0;
    if (!ReadFile(h, buf + offset, len - offset, &got, NULL) || got == 0) {
      return FALSE;
    }
    offset += (uint32_t)got;
  }
  return TRUE;
}

static BOOL write_all_overlapped(HANDLE h, HANDLE ev, const uint8_t* data, uint32_t len) {
  uint32_t offset = 0;
  while (offset < len) {
    ResetEvent(ev);
    OVERLAPPED ov;
    ZeroMemory(&ov, sizeof(ov));
    ov.hEvent = ev;
    DWORD written = 0;
    BOOL ok = WriteFile(h, data + offset, len - offset, &written, &ov);
    if (!ok) {
      if (GetLastError() == ERROR_IO_PENDING) {
        if (!GetOverlappedResult(h, &ov, &written, TRUE)) {
          return FALSE;
        }
      } else {
        return FALSE;
      }
    }
    if (written == 0) {
      return FALSE;
    }
    offset += (uint32_t)written;
  }
  return TRUE;
}

static BOOL read_exact_overlapped(HANDLE h, HANDLE ev, uint8_t* buf, uint32_t len) {
  uint32_t offset = 0;
  while (offset < len) {
    ResetEvent(ev);
    OVERLAPPED ov;
    ZeroMemory(&ov, sizeof(ov));
    ov.hEvent = ev;
    DWORD got = 0;
    BOOL ok = ReadFile(h, buf + offset, len - offset, &got, &ov);
    if (!ok) {
      if (GetLastError() == ERROR_IO_PENDING) {
        if (!GetOverlappedResult(h, &ov, &got, TRUE)) {
          return FALSE;
        }
      } else {
        return FALSE;
      }
    }
    if (got == 0) {
      return FALSE;
    }
    offset += (uint32_t)got;
  }
  return TRUE;
}

static BOOL write_native_frame(HANDLE h_stdout, CRITICAL_SECTION* lock, const char* json_utf8) {
  uint32_t len = (uint32_t)strlen(json_utf8);
  uint8_t header[4];
  header[0] = (uint8_t)(len & 0xffu);
  header[1] = (uint8_t)((len >> 8) & 0xffu);
  header[2] = (uint8_t)((len >> 16) & 0xffu);
  header[3] = (uint8_t)((len >> 24) & 0xffu);

  if (lock != NULL) {
    EnterCriticalSection(lock);
  }
  BOOL ok = write_all_sync(h_stdout, header, 4) &&
            write_all_sync(h_stdout, (const uint8_t*)json_utf8, len);
  FlushFileBuffers(h_stdout);
  if (lock != NULL) {
    LeaveCriticalSection(lock);
  }
  return ok;
}

static BOOL resolve_pipe_name(wchar_t* out_pipe, size_t max_chars) {
  DWORD env_len = GetEnvironmentVariableW(L"SCWC_PROBE_IPC_ENDPOINT", out_pipe, (DWORD)max_chars);
  if (env_len > 0 && env_len < max_chars) {
    return TRUE;
  }

  wchar_t exe_path[MAX_PATH];
  DWORD path_len = GetModuleFileNameW(NULL, exe_path, MAX_PATH);
  if (path_len == 0 || path_len >= MAX_PATH) {
    return FALSE;
  }
  wchar_t* slash = wcsrchr(exe_path, L'\\');
  if (slash == NULL) {
    return FALSE;
  }
  *(slash + 1) = L'\0';

  wchar_t cfg_path[MAX_PATH];
  _snwprintf(cfg_path, MAX_PATH, L"%lsendpoint.txt", exe_path);
  cfg_path[MAX_PATH - 1] = L'\0';

  HANDLE f = CreateFileW(
    cfg_path,
    GENERIC_READ,
    FILE_SHARE_READ,
    NULL,
    OPEN_EXISTING,
    FILE_ATTRIBUTE_NORMAL,
    NULL
  );
  if (f == INVALID_HANDLE_VALUE) {
    return FALSE;
  }
  char utf8_buf[512];
  DWORD read_bytes = 0;
  BOOL ok = ReadFile(f, utf8_buf, sizeof(utf8_buf) - 1, &read_bytes, NULL);
  CloseHandle(f);
  if (!ok || read_bytes == 0) {
    return FALSE;
  }
  utf8_buf[read_bytes] = '\0';
  while (read_bytes > 0 &&
         (utf8_buf[read_bytes - 1] == '\r' ||
          utf8_buf[read_bytes - 1] == '\n' ||
          utf8_buf[read_bytes - 1] == ' ')) {
    utf8_buf[--read_bytes] = '\0';
  }
  if (read_bytes == 0) {
    return FALSE;
  }
  int wlen = MultiByteToWideChar(CP_UTF8, 0, utf8_buf, -1, out_pipe, (int)max_chars);
  return wlen > 1;
}

static BOOL verify_pipe_owned_by_current_user(HANDLE pipe_handle) {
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
  if (!ok || user->User.Sid == NULL) {
    free(user);
    return FALSE;
  }

  PSID owner_sid = NULL;
  PSECURITY_DESCRIPTOR sd = NULL;
  DWORD sec_err = GetSecurityInfo(
    pipe_handle,
    SE_KERNEL_OBJECT,
    OWNER_SECURITY_INFORMATION,
    &owner_sid,
    NULL,
    NULL,
    NULL,
    &sd
  );
  if (sec_err != ERROR_SUCCESS || owner_sid == NULL || sd == NULL) {
    if (sd != NULL) {
      LocalFree(sd);
    }
    free(user);
    return FALSE;
  }

  BOOL matched = EqualSid(owner_sid, user->User.Sid);
  LocalFree(sd);
  free(user);
  return matched;
}

static HANDLE connect_to_pipe(const wchar_t* pipe_name) {
  for (int attempt = 0; attempt < 3; ++attempt) {
    HANDLE h = CreateFileW(
      pipe_name,
      GENERIC_READ | GENERIC_WRITE | READ_CONTROL,
      0,
      NULL,
      OPEN_EXISTING,
      FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS,
      NULL
    );
    if (h != INVALID_HANDLE_VALUE) {
      if (!verify_pipe_owned_by_current_user(h)) {
        CloseHandle(h);
        return INVALID_HANDLE_VALUE;
      }
      return h;
    }
    DWORD err = GetLastError();
    if (err == ERROR_PIPE_BUSY) {
      WaitNamedPipeW(pipe_name, 200);
      continue;
    }
    return INVALID_HANDLE_VALUE;
  }
  return INVALID_HANDLE_VALUE;
}

static DWORD WINAPI pipe_to_stdout_thread(LPVOID param) {
  BridgeContext* ctx = (BridgeContext*)param;
  HANDLE ev = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (ev == NULL) {
    return 1;
  }
  uint8_t header[4];

  while (InterlockedCompareExchange(&ctx->stop_flag, 0, 0) == 0) {
    if (!read_exact_overlapped(ctx->pipe_handle, ev, header, 4)) {
      break;
    }
    uint32_t frame_len =
      ((uint32_t)header[0]) |
      ((uint32_t)header[1] << 8) |
      ((uint32_t)header[2] << 16) |
      ((uint32_t)header[3] << 24);
    if (frame_len == 0) {
      write_native_frame(ctx->h_stdout, &ctx->stdout_lock, INVALID_FRAME_JSON);
      break;
    }
    if (frame_len >= MAX_HOST_TO_EXT_BYTES) {
      write_native_frame(ctx->h_stdout, &ctx->stdout_lock, FRAME_TOO_LARGE_JSON);
      break;
    }
    uint8_t* payload = (uint8_t*)malloc(frame_len);
    if (payload == NULL) {
      break;
    }
    if (!read_exact_overlapped(ctx->pipe_handle, ev, payload, frame_len)) {
      free(payload);
      break;
    }
    EnterCriticalSection(&ctx->stdout_lock);
    BOOL ok = write_all_sync(ctx->h_stdout, header, 4) &&
              write_all_sync(ctx->h_stdout, payload, frame_len);
    FlushFileBuffers(ctx->h_stdout);
    LeaveCriticalSection(&ctx->stdout_lock);
    free(payload);
    if (!ok) {
      break;
    }
  }

  CloseHandle(ev);
  if (InterlockedExchange(&ctx->stop_flag, 1) == 0) {
    write_native_frame(ctx->h_stdout, &ctx->stdout_lock, IPC_DISCONNECTED_JSON);
  }
  return 0;
}

static DWORD WINAPI stdin_to_pipe_thread(LPVOID param) {
  BridgeContext* ctx = (BridgeContext*)param;
  HANDLE ev = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (ev == NULL) {
    return 1;
  }
  uint8_t header[4];

  while (InterlockedCompareExchange(&ctx->stop_flag, 0, 0) == 0) {
    if (!read_exact_sync(ctx->h_stdin, header, 4)) {
      break;
    }
    uint32_t frame_len =
      ((uint32_t)header[0]) |
      ((uint32_t)header[1] << 8) |
      ((uint32_t)header[2] << 16) |
      ((uint32_t)header[3] << 24);
    if (frame_len == 0 || frame_len > MAX_EXT_TO_HOST_BYTES) {
      break;
    }
    uint8_t* payload = (uint8_t*)malloc(frame_len);
    if (payload == NULL) {
      break;
    }
    if (!read_exact_sync(ctx->h_stdin, payload, frame_len)) {
      free(payload);
      break;
    }
    BOOL ok = write_all_overlapped(ctx->pipe_handle, ev, header, 4) &&
              write_all_overlapped(ctx->pipe_handle, ev, payload, frame_len);
    free(payload);
    if (!ok) {
      break;
    }
  }

  CloseHandle(ev);
  InterlockedExchange(&ctx->stop_flag, 1);
  if (ctx->pipe_handle != INVALID_HANDLE_VALUE) {
    CancelIoEx(ctx->pipe_handle, NULL);
  }
  return 0;
}

int WINAPI WinMain(HINSTANCE hInstance, HINSTANCE hPrevInstance, LPSTR lpCmdLine, int nCmdShow) {
  (void)hInstance;
  (void)hPrevInstance;
  (void)lpCmdLine;
  (void)nCmdShow;

  HANDLE h_stdin = GetStdHandle(STD_INPUT_HANDLE);
  HANDLE h_stdout = GetStdHandle(STD_OUTPUT_HANDLE);
  if (h_stdout == INVALID_HANDLE_VALUE || h_stdout == NULL) {
    return 1;
  }

  wchar_t pipe_name[512];
  if (!resolve_pipe_name(pipe_name, 512)) {
    write_native_frame(h_stdout, NULL, APP_NOT_RUNNING_JSON);
    return 0;
  }

  // CRITICAL INVARIANT: Never spawn or launch the Electron app when pipe connect fails.
  HANDLE pipe_handle = connect_to_pipe(pipe_name);
  if (pipe_handle == INVALID_HANDLE_VALUE) {
    write_native_frame(h_stdout, NULL, APP_NOT_RUNNING_JSON);
    return 0;
  }

  BridgeContext ctx;
  ZeroMemory(&ctx, sizeof(ctx));
  ctx.pipe_handle = pipe_handle;
  ctx.h_stdin = h_stdin;
  ctx.h_stdout = h_stdout;
  InitializeCriticalSection(&ctx.stdout_lock);

  HANDLE t_in = CreateThread(NULL, 0, stdin_to_pipe_thread, &ctx, 0, NULL);
  HANDLE t_out = CreateThread(NULL, 0, pipe_to_stdout_thread, &ctx, 0, NULL);
  if (t_in == NULL || t_out == NULL) {
    InterlockedExchange(&ctx.stop_flag, 1);
    CancelIoEx(ctx.pipe_handle, NULL);
    if (t_out != NULL) {
      WaitForSingleObject(t_out, 2000);
      CloseHandle(t_out);
    }
    if (t_in != NULL) {
      CancelSynchronousIo(t_in);
      WaitForSingleObject(t_in, 500);
      CloseHandle(t_in);
    }
    CloseHandle(ctx.pipe_handle);
    DeleteCriticalSection(&ctx.stdout_lock);
    ExitProcess(1);
  }

  HANDLE threads[2] = { t_in, t_out };
  DWORD waited = WaitForMultipleObjects(2, threads, FALSE, INFINITE);

  InterlockedExchange(&ctx.stop_flag, 1);
  if (ctx.pipe_handle != INVALID_HANDLE_VALUE) {
    CancelIoEx(ctx.pipe_handle, NULL);
  }

  if (waited == WAIT_OBJECT_0) {
    // stdin_to_pipe_thread exited first: wait for pipe_to_stdout_thread to finish any in-flight
    // stdout write and release stdout_lock before closing handles or exiting.
    WaitForSingleObject(t_out, 2000);
  } else {
    // pipe_to_stdout_thread exited first: wake stdin_to_pipe_thread cleanly.
    CancelSynchronousIo(t_in);
    WaitForSingleObject(t_in, 500);
  }

  BOOL out_finished = (WaitForSingleObject(t_out, 0) == WAIT_OBJECT_0);
  if (ctx.pipe_handle != INVALID_HANDLE_VALUE) {
    CloseHandle(ctx.pipe_handle);
    ctx.pipe_handle = INVALID_HANDLE_VALUE;
  }
  CloseHandle(t_in);
  CloseHandle(t_out);

  FlushFileBuffers(h_stdout);
  if (out_finished) {
    DeleteCriticalSection(&ctx.stdout_lock);
  }
  ExitProcess(0);
}
