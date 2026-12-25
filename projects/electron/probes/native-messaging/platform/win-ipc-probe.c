#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN

#include <winsock2.h>
#include <windows.h>
#include <aclapi.h>
#include <afunix.h>
#include <sddl.h>
#include <shellapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void print_json_escaped_w(const wchar_t* s) {
  putchar('"');
  if (s != NULL) {
    int utf8_len = WideCharToMultiByte(CP_UTF8, 0, s, -1, NULL, 0, NULL, NULL);
    if (utf8_len > 1) {
      char* buf = (char*)malloc((size_t)utf8_len);
      if (buf != NULL) {
        WideCharToMultiByte(CP_UTF8, 0, s, -1, buf, utf8_len, NULL, NULL);
        for (int i = 0; buf[i] != '\0'; ++i) {
          unsigned char c = (unsigned char)buf[i];
          if (c == '"' || c == '\\') {
            putchar('\\');
            putchar((char)c);
          } else if (c == '\n') {
            fputs("\\n", stdout);
          } else if (c == '\r') {
            fputs("\\r", stdout);
          } else if (c < 0x20) {
            printf("\\u%04x", c);
          } else {
            putchar((char)c);
          }
        }
        free(buf);
      }
    }
  }
  putchar('"');
}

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

static void print_security_info_json(HANDLE h, SE_OBJECT_TYPE obj_type, const wchar_t* user_sid) {
  PSECURITY_DESCRIPTOR sd = NULL;
  PACL dacl = NULL;
  PSID owner_sid = NULL;
  DWORD err = GetSecurityInfo(
    h,
    obj_type,
    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
    &owner_sid,
    NULL,
    &dacl,
    NULL,
    &sd
  );
  if (err != ERROR_SUCCESS) {
    printf("{\"ok\":false,\"win32Error\":%lu}\n", (unsigned long)err);
    return;
  }

  LPWSTR sddl = NULL;
  ConvertSecurityDescriptorToStringSecurityDescriptorW(
    sd,
    SDDL_REVISION_1,
    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
    &sddl,
    NULL
  );

  LPWSTR owner_str = NULL;
  if (owner_sid != NULL) {
    ConvertSidToStringSidW(owner_sid, &owner_str);
  }

  SECURITY_DESCRIPTOR_CONTROL control = 0;
  DWORD rev = 0;
  GetSecurityDescriptorControl(sd, &control, &rev);
  BOOL dacl_protected = (control & SE_DACL_PROTECTED) != 0;

  fputs("{\"ok\":true,\"currentUserSid\":", stdout);
  print_json_escaped_w(user_sid);
  fputs(",\"ownerSid\":", stdout);
  print_json_escaped_w(owner_str);
  printf(",\"daclProtected\":%s,\"sddl\":", dacl_protected ? "true" : "false");
  print_json_escaped_w(sddl);
  fputs(",\"aces\":[", stdout);

  if (dacl != NULL) {
    ACL_SIZE_INFORMATION info;
    if (GetAclInformation(dacl, &info, sizeof(info), AclSizeInformation)) {
      for (DWORD i = 0; i < info.AceCount; ++i) {
        LPVOID ace_ptr = NULL;
        if (!GetAce(dacl, i, &ace_ptr)) {
          continue;
        }
        ACE_HEADER* hdr = (ACE_HEADER*)ace_ptr;
        PSID ace_sid = NULL;
        DWORD mask = 0;
        const wchar_t* ace_type = L"OTHER";
        if (hdr->AceType == ACCESS_ALLOWED_ACE_TYPE) {
          ACCESS_ALLOWED_ACE* a = (ACCESS_ALLOWED_ACE*)ace_ptr;
          ace_sid = (PSID)&a->SidStart;
          mask = a->Mask;
          ace_type = L"ALLOW";
        } else if (hdr->AceType == ACCESS_DENIED_ACE_TYPE) {
          ACCESS_DENIED_ACE* a = (ACCESS_DENIED_ACE*)ace_ptr;
          ace_sid = (PSID)&a->SidStart;
          mask = a->Mask;
          ace_type = L"DENY";
        }
        LPWSTR ace_sid_str = NULL;
        wchar_t name_buf[256] = L"";
        wchar_t domain_buf[256] = L"";
        DWORD name_len = 256;
        DWORD domain_len = 256;
        SID_NAME_USE sid_use = SidTypeUnknown;
        if (ace_sid != NULL) {
          ConvertSidToStringSidW(ace_sid, &ace_sid_str);
          if (!LookupAccountSidW(NULL, ace_sid, name_buf, &name_len, domain_buf, &domain_len, &sid_use)) {
            name_buf[0] = L'\0';
            domain_buf[0] = L'\0';
          }
        }
        if (i > 0) {
          putchar(',');
        }
        fputs("{\"type\":", stdout);
        print_json_escaped_w(ace_type);
        fputs(",\"sid\":", stdout);
        print_json_escaped_w(ace_sid_str);
        fputs(",\"domain\":", stdout);
        print_json_escaped_w(domain_buf);
        fputs(",\"account\":", stdout);
        print_json_escaped_w(name_buf);
        printf(",\"maskHex\":\"0x%08lx\",\"inherited\":%s}",
               (unsigned long)mask,
               (hdr->AceFlags & INHERITED_ACE) ? "true" : "false");
        if (ace_sid_str != NULL) {
          LocalFree(ace_sid_str);
        }
      }
    }
  }

  fputs("]}\n", stdout);
  if (owner_str != NULL) {
    LocalFree(owner_str);
  }
  if (sddl != NULL) {
    LocalFree(sddl);
  }
  LocalFree(sd);
}

static int cmd_inspect(const wchar_t* target, BOOL is_pipe) {
  LPWSTR user_sid = NULL;
  if (!get_current_user_sid_string(&user_sid)) {
    printf("{\"ok\":false,\"error\":\"get_current_user_sid_failed\",\"win32Error\":%lu}\n",
           (unsigned long)GetLastError());
    return 1;
  }

  DWORD flags = is_pipe
    ? FILE_ATTRIBUTE_NORMAL
    : (FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
  HANDLE h = CreateFileW(
    target,
    READ_CONTROL,
    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
    NULL,
    OPEN_EXISTING,
    flags,
    NULL
  );
  if (h == INVALID_HANDLE_VALUE) {
    DWORD err = GetLastError();
    printf("{\"ok\":false,\"error\":\"CreateFileW_failed\",\"win32Error\":%lu}\n", (unsigned long)err);
    LocalFree(user_sid);
    return 1;
  }

  print_security_info_json(h, is_pipe ? SE_KERNEL_OBJECT : SE_FILE_OBJECT, user_sid);
  CloseHandle(h);
  LocalFree(user_sid);
  return 0;
}

static int cmd_serve_secure_pipe(const wchar_t* pipe_path) {
  LPWSTR user_sid = NULL;
  if (!get_current_user_sid_string(&user_sid)) {
    printf("{\"ok\":false,\"error\":\"get_current_user_sid_failed\",\"win32Error\":%lu}\n",
           (unsigned long)GetLastError());
    return 1;
  }

  wchar_t sddl_buf[256];
  _snwprintf(sddl_buf, 256, L"D:P(A;;GA;;;%ls)", user_sid);
  sddl_buf[255] = L'\0';

  PSECURITY_DESCRIPTOR sd = NULL;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(
        sddl_buf, SDDL_REVISION_1, &sd, NULL)) {
    printf("{\"ok\":false,\"error\":\"ConvertSddl_failed\",\"win32Error\":%lu}\n",
           (unsigned long)GetLastError());
    LocalFree(user_sid);
    return 1;
  }

  SECURITY_ATTRIBUTES sa;
  ZeroMemory(&sa, sizeof(sa));
  sa.nLength = sizeof(sa);
  sa.lpSecurityDescriptor = sd;
  sa.bInheritHandle = FALSE;

  HANDLE pipe = CreateNamedPipeW(
    pipe_path,
    PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
    1,
    65536,
    65536,
    0,
    &sa
  );
  LocalFree(sd);

  if (pipe == INVALID_HANDLE_VALUE) {
    printf("{\"ok\":false,\"error\":\"CreateNamedPipeW_failed\",\"win32Error\":%lu}\n",
           (unsigned long)GetLastError());
    LocalFree(user_sid);
    return 1;
  }

  fputs("READY ", stdout);
  print_security_info_json(pipe, SE_KERNEL_OBJECT, user_sid);
  fflush(stdout);
  LocalFree(user_sid);

  BOOL connected = ConnectNamedPipe(pipe, NULL) ? TRUE : (GetLastError() == ERROR_PIPE_CONNECTED);
  if (!connected) {
    CloseHandle(pipe);
    return 2;
  }

  char buf[4096];
  DWORD read_bytes = 0;
  if (ReadFile(pipe, buf, sizeof(buf) - 1, &read_bytes, NULL) && read_bytes > 0) {
    DWORD written = 0;
    WriteFile(pipe, buf, read_bytes, &written, NULL);
    FlushFileBuffers(pipe);
  }
  DisconnectNamedPipe(pipe);
  CloseHandle(pipe);
  return 0;
}

static BOOL build_sockaddr_un(const wchar_t* path_w, SOCKADDR_UN* out_addr) {
  ZeroMemory(out_addr, sizeof(*out_addr));
  out_addr->sun_family = AF_UNIX;
  int len = WideCharToMultiByte(
    CP_UTF8,
    0,
    path_w,
    -1,
    out_addr->sun_path,
    (int)sizeof(out_addr->sun_path),
    NULL,
    NULL
  );
  return len > 1 && len <= (int)sizeof(out_addr->sun_path);
}

static int cmd_serve_af_unix(const wchar_t* sock_path) {
  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
    printf("{\"ok\":false,\"error\":\"WSAStartup_failed\"}\n");
    return 1;
  }

  SOCKET srv = socket(AF_UNIX, SOCK_STREAM, 0);
  if (srv == INVALID_SOCKET) {
    printf("{\"ok\":false,\"error\":\"socket_failed\",\"wsaError\":%d}\n", WSAGetLastError());
    WSACleanup();
    return 1;
  }

  SOCKADDR_UN addr;
  if (!build_sockaddr_un(sock_path, &addr)) {
    printf("{\"ok\":false,\"error\":\"path_too_long\"}\n");
    closesocket(srv);
    WSACleanup();
    return 1;
  }

  if (bind(srv, (struct sockaddr*)&addr, (int)sizeof(addr)) == SOCKET_ERROR) {
    printf("{\"ok\":false,\"error\":\"bind_failed\",\"wsaError\":%d}\n", WSAGetLastError());
    closesocket(srv);
    WSACleanup();
    return 1;
  }

  if (listen(srv, 4) == SOCKET_ERROR) {
    printf("{\"ok\":false,\"error\":\"listen_failed\",\"wsaError\":%d}\n", WSAGetLastError());
    closesocket(srv);
    WSACleanup();
    return 1;
  }

  fputs("READY {\"ok\":true,\"afUnixBound\":true}\n", stdout);
  fflush(stdout);

  SOCKET client = accept(srv, NULL, NULL);
  if (client != INVALID_SOCKET) {
    char buf[4096];
    int n = recv(client, buf, (int)sizeof(buf), 0);
    if (n > 0) {
      send(client, buf, n, 0);
    }
    closesocket(client);
  }

  closesocket(srv);
  WSACleanup();
  return 0;
}

static int cmd_client_af_unix(const wchar_t* sock_path, const wchar_t* payload_w) {
  WSADATA wsa;
  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
    return 1;
  }

  SOCKET sock = socket(AF_UNIX, SOCK_STREAM, 0);
  if (sock == INVALID_SOCKET) {
    WSACleanup();
    return 1;
  }

  SOCKADDR_UN addr;
  if (!build_sockaddr_un(sock_path, &addr)) {
    closesocket(sock);
    WSACleanup();
    return 1;
  }

  if (connect(sock, (struct sockaddr*)&addr, (int)sizeof(addr)) == SOCKET_ERROR) {
    printf("{\"ok\":false,\"error\":\"connect_failed\",\"wsaError\":%d}\n", WSAGetLastError());
    closesocket(sock);
    WSACleanup();
    return 1;
  }

  char payload[1024];
  int len = WideCharToMultiByte(CP_UTF8, 0, payload_w, -1, payload, (int)sizeof(payload), NULL, NULL);
  if (len <= 1) {
    closesocket(sock);
    WSACleanup();
    return 1;
  }
  send(sock, payload, len - 1, 0);

  char recv_buf[1024];
  int n = recv(sock, recv_buf, (int)sizeof(recv_buf) - 1, 0);
  closesocket(sock);
  WSACleanup();
  if (n > 0) {
    recv_buf[n] = '\0';
    BOOL matched = (n == len - 1) && (memcmp(payload, recv_buf, (size_t)n) == 0);
    printf("{\"ok\":%s,\"echoMatched\":%s}\n", matched ? "true" : "false", matched ? "true" : "false");
    return matched ? 0 : 1;
  }
  printf("{\"ok\":false,\"error\":\"empty_reply\"}\n");
  return 1;
}

int main(void) {
  int argc = 0;
  LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  if (argv == NULL || argc < 3) {
    fputs("Usage: win-ipc-probe <inspect-pipe|inspect-file|serve-secure-pipe|serve-af-unix|client-af-unix> <path> [payload]\n", stderr);
    if (argv != NULL) {
      LocalFree(argv);
    }
    return 2;
  }

  int rc = 2;
  if (wcscmp(argv[1], L"inspect-pipe") == 0) {
    rc = cmd_inspect(argv[2], TRUE);
  } else if (wcscmp(argv[1], L"inspect-file") == 0) {
    rc = cmd_inspect(argv[2], FALSE);
  } else if (wcscmp(argv[1], L"serve-secure-pipe") == 0) {
    rc = cmd_serve_secure_pipe(argv[2]);
  } else if (wcscmp(argv[1], L"serve-af-unix") == 0) {
    rc = cmd_serve_af_unix(argv[2]);
  } else if (wcscmp(argv[1], L"client-af-unix") == 0 && argc >= 4) {
    rc = cmd_client_af_unix(argv[2], argv[3]);
  } else {
    fputs("Unknown command\n", stderr);
  }

  LocalFree(argv);
  return rc;
}
