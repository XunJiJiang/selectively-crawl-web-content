import { parseStartupArgs, stringArg } from '../common/config.ts';
import { startTerminal } from '../../terminal/index.ts';
import { resolveCoreRuntime } from '../../terminal/core.ts';

const aliases: Record<string, string> = {
  '-m': '--mode',
  '-b': '--build',
  '-ur': '--use-runtime',
  '-wp': '--web-port',
  '-wh': '--web-host',
};
const args = process.argv.slice(2).map((arg) => {
  const separator = arg.indexOf('=');
  const key = separator < 0 ? arg : arg.slice(0, separator);
  return (aliases[key] ?? key) + (separator < 0 ? '' : arg.slice(separator));
});
const parsed = parseStartupArgs(args);
async function main() {
  resolveCoreRuntime(stringArg(parsed, 'use-runtime'));
  const mode = typeof parsed.mode === 'string' ? parsed.mode : 'prod';
  const { buildWebIfNeeded } = await import('./build.ts');
  await buildWebIfNeeded(parsed.build === true || parsed.build === 'true', mode);
  await startTerminal(args);
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
