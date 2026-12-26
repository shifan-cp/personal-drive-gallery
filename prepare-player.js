import { cpSync, copyFileSync, mkdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const out = "public/player";
mkdirSync(out, {recursive:true});
cpSync("node_modules/@libmedia/avplayer-ui/dist/esm", out, { recursive: true });
copyFileSync("node_modules/@libmedia/avplayer-ui/COPYING.LGPLv3", out + "/LICENSE.txt");
const base = "https://raw.githubusercontent.com/zhaohappy/libmedia/v1.4.0/dist/";
// Pin the upstream decoder bytes and reuse verified assets on subsequent builds.
const checksums = {
  "decode/hevc": "76b2093b50690444e0ab43bfa9cd4d88d1abf93ac9875ac187304709b0406fa0",
  "decode/h264": "b74abea1d814b89dd66d5072f9e0845db6d6b05102536560ed6141025d602120",
  "decode/aac": "9cbef85899775c7431dfffbd704d30fa185089f1f4280e2ea90be07e40b635c8",
  "decode/pcm": "ec82fbecf825a34d35b979b727769cb8380bf1e06e61d30bb79a75c517655cc8",
  "resample/resample": "fbda85374fdb593fe72a73d8dd29d3b4e4a5695439f56ffd53d7928671de238b",
  "stretchpitch/stretchpitch": "9397d474f85fbf3d0bc6b5b78bb500d0329a7a2c4ce212c8531cd56514434a7a"
};
for (const [name, checksum] of Object.entries(checksums)) {
  const file = out + "/" + name.split("/")[1] + ".wasm";
  const valid = bytes => createHash("sha256").update(bytes).digest("hex") === checksum;
  if (existsSync(file) && valid(readFileSync(file))) continue;
  const response = await fetch(base + name + ".wasm");
  if (!response.ok) throw new Error(name + " unavailable: " + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!valid(bytes) || !WebAssembly.validate(bytes)) throw new Error("Unexpected decoder: " + name);
  writeFileSync(file, bytes);
}
writeFileSync(out + "/NOTICE.txt", "libmedia v1.4.0 by Gaoxing Zhao, LGPL-3.0-or-later. See LICENSE.txt. Source and build instructions at https://github.com/zhaohappy/libmedia/tree/v1.4.0");
