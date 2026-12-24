import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

export interface WinJobObjectAddon {
  createJob(): bigint;
  assignProcess(jobHandle: bigint, pid: number): void;
  listPids(jobHandle: bigint): number[];
  terminateJob(jobHandle: bigint, exitCode?: number): void;
  closeJob(jobHandle: bigint): void;
}

const WIN_JOB_OBJECT_C_SOURCE = `#define NAPI_VERSION 8
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <node_api.h>
#include <stdio.h>
#include <stdlib.h>

static void throw_win32_error(napi_env env, const char* op, DWORD err_code) {
  char msg[256];
  snprintf(msg, sizeof(msg), "%s failed (Win32 error %lu)", op, (unsigned long)err_code);
  napi_throw_error(env, "ERR_WIN32_JOB_OBJECT", msg);
}

static napi_value fn_create_job(napi_env env, napi_callback_info info) {
  (void)info;
  HANDLE hJob = CreateJobObjectW(NULL, NULL);
  if (hJob == NULL) {
    throw_win32_error(env, "CreateJobObjectW", GetLastError());
    return NULL;
  }

  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limit_info;
  ZeroMemory(&limit_info, sizeof(limit_info));
  limit_info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

  if (!SetInformationJobObject(
        hJob,
        JobObjectExtendedLimitInformation,
        &limit_info,
        sizeof(limit_info))) {
    DWORD err = GetLastError();
    CloseHandle(hJob);
    throw_win32_error(env, "SetInformationJobObject", err);
    return NULL;
  }

  napi_value result = NULL;
  napi_create_bigint_uint64(env, (uint64_t)(uintptr_t)hJob, &result);
  return result;
}

static napi_value fn_assign_process(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  if (argc < 2) {
    napi_throw_type_error(env, "ERR_INVALID_ARG", "assignProcess(jobHandle, pid) requires 2 arguments");
    return NULL;
  }

  uint64_t raw_handle = 0;
  bool lossless = false;
  if (napi_get_value_bigint_uint64(env, args[0], &raw_handle, &lossless) != napi_ok || !lossless) {
    napi_throw_type_error(env, "ERR_INVALID_ARG", "jobHandle must be a uint64 bigint");
    return NULL;
  }

  uint32_t pid = 0;
  if (napi_get_value_uint32(env, args[1], &pid) != napi_ok || pid == 0) {
    napi_throw_type_error(env, "ERR_INVALID_ARG", "pid must be a positive uint32");
    return NULL;
  }

  HANDLE hJob = (HANDLE)(uintptr_t)raw_handle;
  HANDLE hProcess = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, FALSE, (DWORD)pid);
  if (hProcess == NULL) {
    throw_win32_error(env, "OpenProcess", GetLastError());
    return NULL;
  }

  BOOL assigned = AssignProcessToJobObject(hJob, hProcess);
  DWORD err = assigned ? 0 : GetLastError();
  CloseHandle(hProcess);

  if (!assigned) {
    throw_win32_error(env, "AssignProcessToJobObject", err);
    return NULL;
  }

  napi_value undef = NULL;
  napi_get_undefined(env, &undef);
  return undef;
}

static napi_value fn_list_pids(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  if (argc < 1) {
    napi_throw_type_error(env, "ERR_INVALID_ARG", "listPids(jobHandle) requires 1 argument");
    return NULL;
  }

  uint64_t raw_handle = 0;
  bool lossless = false;
  if (napi_get_value_bigint_uint64(env, args[0], &raw_handle, &lossless) != napi_ok || !lossless) {
    napi_throw_type_error(env, "ERR_INVALID_ARG", "jobHandle must be a uint64 bigint");
    return NULL;
  }

  HANDLE hJob = (HANDLE)(uintptr_t)raw_handle;
  DWORD capacity = 64;
  size_t buf_size = sizeof(JOBOBJECT_BASIC_PROCESS_ID_LIST) + sizeof(ULONG_PTR) * capacity;
  JOBOBJECT_BASIC_PROCESS_ID_LIST* list = (JOBOBJECT_BASIC_PROCESS_ID_LIST*)malloc(buf_size);
  if (list == NULL) {
    napi_throw_error(env, "ERR_OOM", "malloc failed");
    return NULL;
  }

  DWORD returned = 0;
  BOOL ok = QueryInformationJobObject(
      hJob,
      JobObjectBasicProcessIdList,
      list,
      (DWORD)buf_size,
      &returned);
  if (!ok && GetLastError() == ERROR_MORE_DATA && list->NumberOfAssignedProcesses > capacity) {
    capacity = list->NumberOfAssignedProcesses + 16;
    free(list);
    buf_size = sizeof(JOBOBJECT_BASIC_PROCESS_ID_LIST) + sizeof(ULONG_PTR) * capacity;
    list = (JOBOBJECT_BASIC_PROCESS_ID_LIST*)malloc(buf_size);
    if (list == NULL) {
      napi_throw_error(env, "ERR_OOM", "malloc failed");
      return NULL;
    }
    ok = QueryInformationJobObject(
        hJob,
        JobObjectBasicProcessIdList,
        list,
        (DWORD)buf_size,
        &returned);
  }

  if (!ok) {
    DWORD err = GetLastError();
    free(list);
    throw_win32_error(env, "QueryInformationJobObject", err);
    return NULL;
  }

  napi_value arr = NULL;
  napi_create_array_with_length(env, list->NumberOfProcessIdsInList, &arr);
  for (DWORD i = 0; i < list->NumberOfProcessIdsInList; ++i) {
    napi_value val = NULL;
    napi_create_uint32(env, (uint32_t)list->ProcessIdList[i], &val);
    napi_set_element(env, arr, i, val);
  }

  free(list);
  return arr;
}

static napi_value fn_terminate_job(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  if (argc < 1) {
    napi_throw_type_error(env, "ERR_INVALID_ARG", "terminateJob(jobHandle, exitCode?) requires at least 1 argument");
    return NULL;
  }

  uint64_t raw_handle = 0;
  bool lossless = false;
  if (napi_get_value_bigint_uint64(env, args[0], &raw_handle, &lossless) != napi_ok || !lossless) {
    napi_throw_type_error(env, "ERR_INVALID_ARG", "jobHandle must be a uint64 bigint");
    return NULL;
  }

  uint32_t exit_code = 1;
  if (argc >= 2) {
    napi_valuetype arg_type = napi_undefined;
    napi_typeof(env, args[1], &arg_type);
    if (arg_type == napi_number) {
      napi_get_value_uint32(env, args[1], &exit_code);
    }
  }

  HANDLE hJob = (HANDLE)(uintptr_t)raw_handle;
  if (!TerminateJobObject(hJob, (UINT)exit_code)) {
    throw_win32_error(env, "TerminateJobObject", GetLastError());
    return NULL;
  }

  napi_value undef = NULL;
  napi_get_undefined(env, &undef);
  return undef;
}

static napi_value fn_close_job(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  if (argc < 1) {
    napi_throw_type_error(env, "ERR_INVALID_ARG", "closeJob(jobHandle) requires 1 argument");
    return NULL;
  }

  uint64_t raw_handle = 0;
  bool lossless = false;
  if (napi_get_value_bigint_uint64(env, args[0], &raw_handle, &lossless) != napi_ok || !lossless) {
    napi_throw_type_error(env, "ERR_INVALID_ARG", "jobHandle must be a uint64 bigint");
    return NULL;
  }

  if (raw_handle != 0) {
    HANDLE hJob = (HANDLE)(uintptr_t)raw_handle;
    CloseHandle(hJob);
  }

  napi_value undef = NULL;
  napi_get_undefined(env, &undef);
  return undef;
}

static napi_value init_addon(napi_env env, napi_value exports) {
  napi_property_descriptor desc[] = {
    { "createJob", NULL, fn_create_job, NULL, NULL, NULL, napi_default, NULL },
    { "assignProcess", NULL, fn_assign_process, NULL, NULL, NULL, napi_default, NULL },
    { "listPids", NULL, fn_list_pids, NULL, NULL, NULL, napi_default, NULL },
    { "terminateJob", NULL, fn_terminate_job, NULL, NULL, NULL, napi_default, NULL },
    { "closeJob", NULL, fn_close_job, NULL, NULL, NULL, napi_default, NULL },
  };
  napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init_addon)
`;

const BINDING_GYP_SOURCE = JSON.stringify(
  {
    targets: [
      {
        target_name: 'win_job_object',
        sources: ['win_job_object.c'],
      },
    ],
  },
  null,
  2,
);

export interface BuildWinJobObjectOptions {
  readonly electronVersion: string;
  readonly arch: string;
  readonly distUrl: string;
  readonly forceRebuild?: boolean;
}

export interface BuildWinJobObjectResult {
  readonly addonPath: string;
  readonly rebuilt: boolean;
  readonly durationMs: number;
}

export function buildIsolatedWinJobObjectAddon(
  options: BuildWinJobObjectOptions,
): BuildWinJobObjectResult {
  const startedAt = Date.now();
  const sourceHash = createHash('sha256')
    .update(WIN_JOB_OBJECT_C_SOURCE)
    .update(BINDING_GYP_SOURCE)
    .digest('hex')
    .slice(0, 12);
  const workDir = path.join(
    os.tmpdir(),
    'scwc-t02-runtime-utility',
    `win-job-object-${options.arch}-${sourceHash}`,
  );
  const outputPath = path.join(workDir, 'out', 'win_job_object.node');

  if (!options.forceRebuild && fs.existsSync(outputPath)) {
    return {
      addonPath: outputPath,
      rebuilt: false,
      durationMs: Date.now() - startedAt,
    };
  }

  const srcDir = path.join(workDir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  fs.writeFileSync(path.join(srcDir, 'win_job_object.c'), WIN_JOB_OBJECT_C_SOURCE, 'utf8');
  fs.writeFileSync(path.join(srcDir, 'binding.gyp'), BINDING_GYP_SOURCE, 'utf8');

  const nodeGypCommand = 'node-gyp.exe';
  const result = spawnSync(
    nodeGypCommand,
    [
      'rebuild',
      '--release',
      '--runtime=electron',
      `--target=${options.electronVersion}`,
      `--arch=${options.arch}`,
      `--dist-url=${options.distUrl}`,
    ],
    {
      cwd: srcDir,
      encoding: 'utf8',
      stdio: 'pipe',
      windowsHide: true,
    },
  );

  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr, result.error?.message]
      .filter((part) => typeof part === 'string' && part.trim().length > 0)
      .join('\n');
    throw new Error(
      `Failed to build isolated Win32 Job Object N-API addon (exit ${String(result.status)}):\n${detail}`,
    );
  }

  const builtBinary = path.join(srcDir, 'build', 'Release', 'win_job_object.node');
  if (!fs.existsSync(builtBinary)) {
    throw new Error(
      `Expected Win32 Job Object addon at ${builtBinary}, but file was not produced.`,
    );
  }
  fs.copyFileSync(builtBinary, outputPath);

  return {
    addonPath: outputPath,
    rebuilt: true,
    durationMs: Date.now() - startedAt,
  };
}

export function loadWinJobObjectAddon(addonPath: string): WinJobObjectAddon {
  const req = createRequire(import.meta.url);
  return req(addonPath) as WinJobObjectAddon;
}
