import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = join(ROOT, "dist");
const SKIP = new Set(["dist", "scripts", "node_modules", ".git", ".github", ".vercel", "vercel.json", "package.json", "package-lock.json"]);

function jpegSize(data) {
  let offset = 2;
  while (offset + 9 < data.length) {
    if (data[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = data[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = data.readUInt16BE(offset + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: data.readUInt16BE(offset + 7), height: data.readUInt16BE(offset + 5) };
    }
    offset += 2 + length;
  }
  return null;
}

function webpSize(data) {
  const chunk = data.toString("ascii", 12, 16);
  if (chunk === "VP8X") return { width: 1 + data.readUIntLE(24, 3), height: 1 + data.readUIntLE(27, 3) };
  if (chunk === "VP8L") {
    const bits = data.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8 ") return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
  return null;
}

function imageSize(data) {
  if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) return jpegSize(data);
  if (data.length > 30 && data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP") return webpSize(data);
  if (data.length > 10 && data.toString("ascii", 0, 3) === "GIF") return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  return null;
}

async function readSource(src) {
  if (src.startsWith("data:image/")) return Buffer.from(src.slice(src.indexOf(",") + 1), "base64");
  const path = resolve(ROOT, decodeURI(src.split(/[?#]/)[0]));
  if (!path.startsWith(ROOT)) return null;
  try {
    return await readFile(path);
  } catch {
    return null;
  }
}

async function main() {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  for (const entry of await readdir(ROOT)) {
    if (SKIP.has(entry)) continue;
    await cp(join(ROOT, entry), join(OUT, entry), { recursive: true });
  }

  const page = await readFile(join(ROOT, "index.html"), "utf8");
  const tags = [...page.matchAll(/<img\b[^>]*?\ssrc="([^"]+)"[^>]*>/g)];
  const replacements = new Map();
  let sized = 0;
  for (const match of tags) {
    const tag = match[0];
    if (!tag.includes('loading="lazy"') || (/\swidth="\d+"/.test(tag) && /\sheight="\d+"/.test(tag))) continue;
    const data = await readSource(match[1]);
    const size = data && imageSize(data);
    if (!size) {
      console.warn(`Size unknown, left unchanged: ${match[1].slice(0, 60)}`);
      continue;
    }
    replacements.set(match.index, tag.slice(0, -1).replace(/\/$/, "").trimEnd() + ` width="${size.width}" height="${size.height}">`);
    sized++;
  }

  let fixed = "";
  let last = 0;
  for (const match of tags) {
    if (!replacements.has(match.index)) continue;
    fixed += page.slice(last, match.index) + replacements.get(match.index);
    last = match.index + match[0].length;
  }
  fixed += page.slice(last);
  await writeFile(join(OUT, "index.html"), fixed, "utf8");
  console.log(`dist/index.html: ${sized} lazy plates now carry width and height`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
