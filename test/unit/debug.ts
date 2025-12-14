import rDebug = require("debug");
import * as sinon from "sinon";
import { expect } from "chai";
import debug, {
  addRedactionKeys,
  getStringValue,
  MAX_ARGUMENT_LENGTH,
  parseLogLevel,
  redactValue,
  setGlobalContext,
  setLogLevel,
} from "../../lib/utils/debug";

describe("utils/debug", () => {
  afterEach(() => {
    rDebug.enable(process.env.DEBUG || "");
    setLogLevel("debug");
    setGlobalContext({});
  });

  describe(".exports.getStringValue", () => {
    it("should return a string or undefined", () => {
      expect(getStringValue(true)).to.be.undefined;
      expect(getStringValue(undefined)).to.be.undefined;
      expect(getStringValue(null)).to.be.undefined;
      expect(getStringValue(false)).to.be.undefined;
      expect(getStringValue(1)).to.be.undefined;
      expect(getStringValue(1.1)).to.be.undefined;
      expect(getStringValue(-1)).to.be.undefined;
      expect(getStringValue(-1.1)).to.be.undefined;

      expect(getStringValue("abc")).to.be.a("string");
      expect(
        getStringValue(Buffer.from ? Buffer.from("abc") : Buffer.from("abc"))
      ).to.be.a("string");
      expect(getStringValue(new Date())).to.be.a("string");
      expect(getStringValue({ foo: { bar: "qux" } })).to.be.a("string");
    });
  });

  describe(".exports", () => {
    it("should return a function", () => {
      expect(debug("test")).to.be.a("function");
    });

    it("should output to console if DEBUG is set", () => {
      const dbgNS = "ioredis:debugtest";

      rDebug.enable(dbgNS);

      const logspy = sinon.spy();
      const fn = debug("debugtest");

      // @ts-expect-error
      fn.log = logspy;

      // @ts-expect-error
      expect(fn.enabled).to.equal(true);
      // @ts-expect-error
      expect(fn.namespace).to.equal(dbgNS);

      let data = [],
        i = 0;

      while (i < 1000) {
        data.push(String(i));
        i += 1;
      }

      const datastr = JSON.stringify(data);

      fn("my message %s", { json: data });
      expect(logspy.called).to.equal(true);

      const args = logspy.getCall(0).args;

      const wantedArglen =
        30 + // " ... <REDACTED full-length="">"
        MAX_ARGUMENT_LENGTH + // max-length of redacted string
        datastr.length.toString().length; // length of string of string length (inception much?)

      expect(args.length).to.be.above(1);
      expect(args[1]).to.be.a("string");
      expect(args[1].length).to.equal(wantedArglen);
    });
  });

  describe("log level handling", () => {
    const dbgNS = "ioredis:debug-level";

    beforeEach(() => {
      rDebug.enable(dbgNS);
    });

    it("honors IOREDIS_LOG_LEVEL via setter", () => {
      const logspy = sinon.spy();
      const fn = debug("debug-level");

      // @ts-expect-error
      fn.log = logspy;

      setLogLevel("warn");
      fn("this should be suppressed");
      expect(logspy.called).to.equal(false);

      fn.warn("this should be logged");
      expect(logspy.called).to.equal(true);
    });

    it("parses environment log levels case-insensitively", () => {
      expect(parseLogLevel("ERROR")).to.equal("error");
      expect(parseLogLevel("Warn")).to.equal("warn");
      expect(parseLogLevel("invalid" as any)).to.be.undefined;
    });
  });

  describe("context-aware logging", () => {
    const dbgNS = "ioredis:debug-context";

    beforeEach(() => {
      rDebug.enable(dbgNS);
      setLogLevel("trace");
      setGlobalContext({});
    });

    it("merges global and local context while redacting sensitive keys", () => {
      const logspy = sinon.spy();
      const fn = debug("debug-context", { requestId: "abc" });

      addRedactionKeys(["apiKey"]);

      // @ts-expect-error
      fn.log = logspy;

      setGlobalContext({ tenant: "example", password: "secret" });

      fn.info("context test", { apiKey: "123", nested: { token: "456" } });

      expect(logspy.called).to.equal(true);
      const callArgs = logspy.getCall(0).args.join(" ");
      expect(callArgs).to.include("[context");
      expect(callArgs).to.not.include("secret");
      expect(callArgs).to.not.include("123");
      expect(callArgs).to.not.include("456");
      expect(callArgs).to.include("requestId");
      expect(callArgs).to.include("tenant");
    });
  });

  describe("redaction", () => {
    it("redacts configured keys deeply", () => {
      addRedactionKeys(["secretKey"]);
      const payload = { outer: { secretKey: "value", open: "data" } } as const;
      const redacted = redactValue(payload);

      expect(redacted.outer.secretKey).to.equal("<REDACTED>");
      expect(redacted.outer.open).to.equal("data");
    });
  });
});
