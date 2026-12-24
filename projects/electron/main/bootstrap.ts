export type Disposer = () => void | Promise<void>;

export interface DisposerFailure {
  readonly name: string;
  readonly error: unknown;
}

export interface DisposeReport {
  readonly ok: boolean;
  readonly disposed: readonly string[];
  readonly failures: readonly DisposerFailure[];
}

export interface BootstrapErrorPayload {
  readonly code: 'LIFECYCLE_DISPOSED' | 'BOOTSTRAP_INIT_FAILED';
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export class BootstrapError extends Error {
  readonly code: BootstrapErrorPayload['code'];
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(payload: BootstrapErrorPayload, options?: ErrorOptions) {
    super(payload.message, options);
    this.name = 'BootstrapError';
    this.code = payload.code;
    this.details = payload.details;
  }
}

export interface BootstrapLifecycle {
  readonly isDisposed: () => boolean;
  readonly registerDisposer: (name: string, dispose: Disposer) => void;
  readonly dispose: () => Promise<DisposeReport>;
}

interface DisposerEntry {
  readonly name: string;
  readonly dispose: Disposer;
}

/**
 * Create an isolated composition-root lifecycle without implicit module-level mutable state.
 * Registered disposers always execute in strict LIFO (reverse registration) order, and a failing
 * disposer never blocks remaining cleanup hooks from running.
 */
export function createBootstrapLifecycle(): BootstrapLifecycle {
  const entries: DisposerEntry[] = [];
  let disposePromise: Promise<DisposeReport> | undefined;

  const isDisposed = (): boolean => disposePromise !== undefined;

  const registerDisposer = (name: string, dispose: Disposer): void => {
    if (disposePromise !== undefined) {
      throw new BootstrapError({
        code: 'LIFECYCLE_DISPOSED',
        message: `Cannot register disposer "${name}" after bootstrap lifecycle disposal has started.`,
        details: { name },
      });
    }
    entries.push({ name, dispose });
  };

  const dispose = (): Promise<DisposeReport> => {
    if (disposePromise !== undefined) {
      return disposePromise;
    }

    const snapshot = entries.splice(0, entries.length);
    disposePromise = (async (): Promise<DisposeReport> => {
      const disposed: string[] = [];
      const failures: DisposerFailure[] = [];

      for (let index = snapshot.length - 1; index >= 0; index -= 1) {
        const entry = snapshot[index];
        if (!entry) {
          continue;
        }
        try {
          await entry.dispose();
          disposed.push(entry.name);
        } catch (error) {
          failures.push({ name: entry.name, error });
        }
      }

      return {
        ok: failures.length === 0,
        disposed,
        failures,
      };
    })();

    return disposePromise;
  };

  return {
    isDisposed,
    registerDisposer,
    dispose,
  };
}

export interface BootstrapResult<TContext> {
  readonly context: TContext;
  readonly lifecycle: BootstrapLifecycle;
  readonly dispose: () => Promise<DisposeReport>;
}

/**
 * Execute composition-root initialization with automatic reverse-order rollback if setup fails.
 */
export async function runBootstrap<TContext>(
  setup: (lifecycle: BootstrapLifecycle) => TContext | Promise<TContext>,
): Promise<BootstrapResult<TContext>> {
  const lifecycle = createBootstrapLifecycle();
  try {
    const context = await setup(lifecycle);
    return {
      context,
      lifecycle,
      dispose: lifecycle.dispose,
    };
  } catch (error) {
    const cleanupReport = await lifecycle.dispose();
    throw new BootstrapError(
      {
        code: 'BOOTSTRAP_INIT_FAILED',
        message:
          'Bootstrap initialization failed; registered resources were disposed in reverse order.',
        details: {
          disposed: cleanupReport.disposed,
          cleanupFailureCount: cleanupReport.failures.length,
          cleanupFailures: cleanupReport.failures,
        },
      },
      { cause: error },
    );
  }
}
