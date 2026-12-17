import test from "node:test";
import assert from "node:assert/strict";
import { describeApk, checkVersion, isCurrent } from "./phone-release.mjs";

const badging = "package: name='os.josh.phone' versionCode='11' versionName='0.2.8'";
process.env.JOSH_OS_APK_SHA256 = "a".repeat(64);
const signatures = "Signer #1 certificate SHA-256 digest: " + process.env.JOSH_OS_APK_SHA256;
const apk = describeApk(badging, signatures, Buffer.from("sample"));

test("rejects non-release, wrong package, missing, wrong and extra signers", () => {
  for (const details of [badging + "\napplication-debuggable", badging.replace("phone", "phone.debug")]) {
    assert.throws(() => describeApk(details, signatures, Buffer.from("sample")));
  }
  for (const cert of ["", signatures.slice(0, -1), signatures + "\n" + signatures]) {
    assert.throws(() => describeApk(badging, cert, Buffer.from("sample")));
  }
});
test("only a strictly newer code can replace the installed APK", () => {
  assert.equal(checkVersion(apk, apk), "current");
  assert.equal(checkVersion({ code: 10 }, apk), "upgrade");
  for (const code of [NaN, 11, 12]) assert.throws(() => checkVersion({ code }, apk));
});
test("verification requires a fresh report of the exact published release", () => {
  const report = { ...apk, seen: Date.now() };
  assert.ok(isCurrent(report, apk));
  assert.ok(!isCurrent(report, null));
  for (const diff of [{ code: 12 }, { sha256: "wrong" }, { version: "1.2.3" }, { seen: 0 }]) {
    assert.ok(!isCurrent({ ...report, ...diff }, apk));
  }
});
