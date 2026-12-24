import { describe, expect, it } from 'vitest';
import { BootstrapError, createBootstrapLifecycle, runBootstrap } from './bootstrap.ts';
import {
  createLinuxNotImplementedError,
  DesktopPlatformError,
  getPlatformRuntimeInfo,
} from './platform/index.ts';

describe('bootstrap lifecycle', () => {
  it('executes registered disposers in strict reverse order and stays idempotent', async () => {
    const events: string[] = [];
    const lifecycle = createBootstrapLifecycle();

    lifecycle.registerDisposer('first', () => {
      events.push('first');
    });
    lifecycle.registerDisposer('second', async () => {
      await Promise.resolve();
      events.push('second');
    });
    lifecycle.registerDisposer('third', () => {
      events.push('third');
    });

    const firstReport = await lifecycle.dispose();
    const secondReport = await lifecycle.dispose();

    expect(firstReport).toEqual({
      ok: true,
      disposed: ['third', 'second', 'first'],
      failures: [],
    });
    expect(secondReport).toBe(firstReport);
    expect(events).toEqual(['third', 'second', 'first']);
    expect(lifecycle.isDisposed()).toBe(true);
    expect(() => {
      lifecycle.registerDisposer('late', () => {
        events.push('late');
      });
    }).toThrowError(BootstrapError);
  });

  it('continues disposing earlier resources when a disposer throws', async () => {
    const events: string[] = [];
    const boom = new Error('second disposer failed');
    const lifecycle = createBootstrapLifecycle();

    lifecycle.registerDisposer('first', () => {
      events.push('first');
    });
    lifecycle.registerDisposer('second', () => {
      events.push('second-attempt');
      throw boom;
    });
    lifecycle.registerDisposer('third', () => {
      events.push('third');
    });

    const report = await lifecycle.dispose();

    expect(events).toEqual(['third', 'second-attempt', 'first']);
    expect(report.ok).toBe(false);
    expect(report.disposed).toEqual(['third', 'first']);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0]).toEqual({ name: 'second', error: boom });
  });

  it('rolls back already registered resources in reverse order when setup throws', async () => {
    const events: string[] = [];
    const initError = new Error('init boom');
    const cleanupError = new Error('cleanup boom');

    let caught: unknown;
    try {
      await runBootstrap((lifecycle) => {
        lifecycle.registerDisposer('db', () => {
          events.push('dispose:db');
        });
        lifecycle.registerDisposer('ipc', () => {
          events.push('dispose:ipc');
          throw cleanupError;
        });
        lifecycle.registerDisposer('session', () => {
          events.push('dispose:session');
        });
        throw initError;
      });
    } catch (error) {
      caught = error;
    }

    expect(events).toEqual(['dispose:session', 'dispose:ipc', 'dispose:db']);
    expect(caught).toBeInstanceOf(BootstrapError);
    if (caught instanceof BootstrapError) {
      expect(caught.code).toBe('BOOTSTRAP_INIT_FAILED');
      expect(caught.cause).toBe(initError);
      expect(caught.details).toMatchObject({
        disposed: ['session', 'db'],
        cleanupFailureCount: 1,
      });
    }
  });
});

describe('platform adapter reservation', () => {
  it('supports win32 and darwin, reserves linux safely, and rejects unknown platforms', () => {
    expect(getPlatformRuntimeInfo('win32', 'x64')).toEqual({
      platform: 'win32',
      arch: 'x64',
      supportedInCurrentRelease: true,
    });
    expect(getPlatformRuntimeInfo('darwin', 'arm64')).toEqual({
      platform: 'darwin',
      arch: 'arm64',
      supportedInCurrentRelease: true,
    });
    expect(getPlatformRuntimeInfo('linux', 'x64')).toMatchObject({
      platform: 'linux',
      arch: 'x64',
      supportedInCurrentRelease: false,
    });

    const linuxError = createLinuxNotImplementedError('native-messaging');
    expect(linuxError).toBeInstanceOf(DesktopPlatformError);
    expect(linuxError.code).toBe('LINUX_NOT_IMPLEMENTED');

    expect(() => getPlatformRuntimeInfo('freebsd', 'x64')).toThrowError(DesktopPlatformError);
  });
});
