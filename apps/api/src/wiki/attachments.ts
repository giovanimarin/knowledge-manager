import { mimeForFilename } from "./attachment-types.js";
import { decodeFile } from "./conversions.js";
import { IdentityError, string } from "../identity/security.js";

const matches = (bytes: Buffer, prefix: string) =>
  bytes.subarray(0, prefix.length).equals(Buffer.from(prefix, "latin1"));

export function attachmentInput(body: Record<string, unknown>) {
  const filename = string(body.filename, 180);
  const type = string(body.contentType, 100);
  const bytes = decodeFile(body.data);
  const extension = filename.split(".").at(-1)?.toLowerCase() ?? "";
  if (
    !bytes.length ||
    /[\\/]/.test(filename) ||
    [...filename].some((char) => char.charCodeAt(0) < 32) ||
    mimeForFilename(filename) !== type
  )
    throw new IdentityError(400);
  let valid = true;
  if (type.startsWith("text/")) {
    try {
      valid = !new TextDecoder("utf-8", { fatal: true })
        .decode(bytes)
        .includes("\0");
    } catch {
      valid = false;
    }
  } else if (extension === "pdf") valid = matches(bytes, "%PDF-");
  else if (["docx", "xlsx", "pptx", "zip"].includes(extension))
    valid = matches(bytes, "PK\x03\x04") || matches(bytes, "PK\x05\x06");
  else if (["doc", "xls", "ppt"].includes(extension))
    valid = bytes.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex"));
  else if (extension === "png") valid = matches(bytes, "\x89PNG\r\n\x1a\n");
  else if (["jpg", "jpeg"].includes(extension))
    valid = matches(bytes, "\xff\xd8\xff");
  else if (extension === "gif")
    valid = matches(bytes, "GIF87a") || matches(bytes, "GIF89a");
  else if (extension === "ogg") valid = matches(bytes, "OggS");
  else if (extension === "webp" || extension === "wav")
    valid =
      matches(bytes, "RIFF") &&
      bytes.toString("ascii", 8, 12) ===
        (extension === "webp" ? "WEBP" : "WAVE");
  else if (extension === "mp4")
    valid = bytes.toString("ascii", 4, 8) === "ftyp";
  else if (extension === "mp3")
    valid =
      matches(bytes, "ID3") ||
      (bytes.length > 1 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0);
  if (!valid) throw new IdentityError(400);
  return { filename, type, bytes };
}

export { scanAttachment } from "@km/foundation";
