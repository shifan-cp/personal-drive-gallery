import test from "node:test";
import assert from "node:assert/strict";
import { validateUploadBatch } from "../public/shared/upload-validation.js";

const gb = 1024 ** 3;
const photo = size => ({ type: "image/jpeg", size });
const video = size => ({ type: "video/mp4", size });
test("repeat mixed batches and individual files can reach 1 GB", () => {
  for (const files of [[photo(gb)], [video(gb)], [photo(gb/4), video(3*gb/4)]]) {
    assert.equal(validateUploadBatch(files), gb);
  }
  assert.throws(() => validateUploadBatch([photo(1), video(gb)]), /1 GB/);
});
test("invalid selections fail before transfer", () => {
  for (const file of [photo(0), {type:"image/svg+xml",size:1}, {type:"application/pdf",size:1}]) {
    assert.throws(() => validateUploadBatch([video(1), file]));
  }
});
