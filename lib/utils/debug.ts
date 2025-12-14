import debug from "debug";

const MAX_ARGUMENT_LENGTH = 200;
const NAMESPACE_PREFIX = "ioredis";
const DEFAULT_REDACTION_KEYS = [
  "password",
  "pwd",
  "passwd",
  "secret",
  "token",
  "auth",
  "authorization",
  "accessToken",
  "refreshToken",
];

type LogLevel = "error" | "warn" | "info" | "debug" | "trace";
type LoggerContext = Record<string, unknown>;

const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
  trace: 4,
};

let globalLogLevel: LogLevel = "debug";
let globalContext: LoggerContext = {};
const redactionKeys = new Set(DEFAULT_REDACTION_KEYS);

function parseLogLevel(level?: string): LogLevel | undefined {
  if (!level) {
    return undefined;
  }
  const normalized = level.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(LOG_LEVEL_WEIGHT, normalized)) {
    return normalized as LogLevel;
  }
  return undefined;
}

const envLogLevel = parseLogLevel(process.env.IOREDIS_LOG_LEVEL);
if (envLogLevel) {
  globalLogLevel = envLogLevel;
}

/**
 * helper function that tried to get a string value for
 * arbitrary "debug" arg while applying redaction
 */
function getStringValue(v: any): string | void {
  if (v === null) {
    return;
  }

  switch (typeof v) {
    case "boolean":
      return;
    case "number":
      return;

    case "object":
      if (Buffer.isBuffer(v)) {
        return v.toString("hex");
      }
      if (Array.isArray(v)) {
        return v.map(redactValue).join(",");
      }

      try {
        return JSON.stringify(redactValue(v));
      } catch (e) {
        return;
      }

    case "string":
      return v;
  }
}

/**
 * helper function that redacts a string representation of a "debug" arg
 */
function genRedactedString(str: string, maxLen: number): string {
  const { length } = str;

  return length <= maxLen
    ? str
    : str.slice(0, maxLen) + ' ... <REDACTED full-length="' + length + '">';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function redactValue<T>(value: T, seen: WeakSet<any> = new WeakSet()): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return value;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen)) as unknown as T;
  }

  if (!isPlainObject(value)) {
    return value;
  }

  const clone: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(value)) {
    if (redactionKeys.has(key)) {
      clone[key] = "<REDACTED>";
      continue;
    }
    clone[key] = redactValue(val, seen);
  }

  return clone as unknown as T;
}

function shouldLog(level: LogLevel): boolean {
  return LOG_LEVEL_WEIGHT[level] <= LOG_LEVEL_WEIGHT[globalLogLevel];
}

function normalizeArgs(
  level: LogLevel,
  context: LoggerContext,
  args: any[]
): any[] {
  if (!args.length) {
    args = ["<no message provided>"];
  }

  const [message, ...rest] = args;
  const prefixedArgs = [] as any[];
  const prefix = `[${level.toUpperCase()}] `;

  if (typeof message === "string") {
    prefixedArgs.push(prefix + message);
  } else {
    prefixedArgs.push(prefix);
    prefixedArgs.push(message);
  }

  for (let i = 0; i < rest.length; i++) {
    const str = getStringValue(rest[i]);
    if (typeof str === "string" && str.length > MAX_ARGUMENT_LENGTH) {
      prefixedArgs.push(genRedactedString(str, MAX_ARGUMENT_LENGTH));
    } else {
      prefixedArgs.push(rest[i]);
    }
  }

  const combinedContext = { ...globalContext, ...context };
  if (Object.keys(combinedContext).length) {
    prefixedArgs.push(`[context ${JSON.stringify(redactValue(combinedContext))}]`);
  }

  return prefixedArgs;
}

interface LoggingFunction extends Function {
  (...args: any[]): void;
  namespace: string;
  enabled: boolean;
  destroy?: () => void;
  log: any;
  error: (...args: any[]) => void;
  warn: (...args: any[]) => void;
  info: (...args: any[]) => void;
  trace: (...args: any[]) => void;
  child: (childNamespace: string, context?: LoggerContext) => LoggingFunction;
  withContext: (context: LoggerContext) => LoggingFunction;
  level: () => LogLevel;
}

/**
 * a wrapper for the `debug` module, used to generate
 * "debug functions" that trim the values in their output and expose
 * richer logging primitives
 */
export default function genDebugFunction(
  namespace: string,
  context: LoggerContext = {}
): LoggingFunction {
  const fn = debug(`${NAMESPACE_PREFIX}:${namespace}`);
  let loggerContext = { ...context };

  function logWithLevel(level: LogLevel, ...args: any[]): void {
    if (!fn.enabled || !shouldLog(level)) {
      return; // no-op
    }

    const finalArgs = normalizeArgs(level, loggerContext, args);
    return fn.apply(null, finalArgs);
  }

  const wrappedDebug: LoggingFunction = Object.assign(
    (...args: any[]) => logWithLevel("debug", ...args),
    {
      error: (...args: any[]) => logWithLevel("error", ...args),
      warn: (...args: any[]) => logWithLevel("warn", ...args),
      info: (...args: any[]) => logWithLevel("info", ...args),
      trace: (...args: any[]) => logWithLevel("trace", ...args),
      child: (childNamespace: string, childContext: LoggerContext = {}) =>
        genDebugFunction(`${namespace}:${childNamespace}`, {
          ...loggerContext,
          ...childContext,
        }),
      withContext: (ctx: LoggerContext) => {
        loggerContext = { ...loggerContext, ...ctx };
        return wrappedDebug;
      },
      level: () => globalLogLevel,
    }
  );

  Object.defineProperties(wrappedDebug, {
    namespace: {
      get() {
        return fn.namespace;
      },
    },
    enabled: {
      get() {
        return fn.enabled;
      },
    },
    destroy: {
      get() {
        return fn.destroy;
      },
    },
    log: {
      get() {
        return fn.log;
      },
      set(l) {
        fn.log = l;
      },
    },
  });
  return wrappedDebug;
}

function setLogLevel(level: LogLevel): void {
  globalLogLevel = level;
}

function setGlobalContext(context: LoggerContext): void {
  globalContext = { ...context };
}

function addRedactionKeys(keys: string[]): void {
  keys.forEach((key) => redactionKeys.add(key));
}

// TODO: remove these
// expose private stuff for unit-testing
export {
  MAX_ARGUMENT_LENGTH,
  getStringValue,
  genRedactedString,
  parseLogLevel,
  redactValue,
  setLogLevel,
  setGlobalContext,
  addRedactionKeys,
};
