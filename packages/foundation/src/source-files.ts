// Larger files arrive in parts of up to this size.
export const maxPart = 8 * 1024 * 1024;
export const maxWholeFile = 20 * 1024 * 1024;

const office = "application/vnd.openxmlformats-officedocument.";
const types = new Map([
  ["pdf", "application/pdf"],
  ["docx", office + "wordprocessingml.document"],
  ["xlsx", office + "spreadsheetml.sheet"],
  ["pptx", office + "presentationml.presentation"],
  ["csv", "text/csv"],
  ["md", "text/markdown"],
  ["mdx", "text/markdown"],
  ["markdown", "text/markdown"],
  ["txt", "text/plain"],
  ["rst", "text/plain"],
  ["adoc", "text/plain"],
  ["vtt", "text/vtt"],
  ["srt", "application/x-subrip"],
]);

export const sourceFileType = (name: string) => {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  return types.get(extension);
};

// Compares the content, or its beginning, with the type the name announces.
export function sourceFileProblem(name: string, bytes: Buffer) {
  const type = sourceFileType(name);
  if (!type) return "unsupported";
  if (!bytes.length) return "empty";
  if (type === "application/pdf")
    // Some producers write a few bytes before the header.
    return bytes.subarray(0, 1024).includes("%PDF-") ? null : "unreadable";
  if (type.startsWith(office))
    return bytes.subarray(0, 4).equals(Buffer.from("PK\x03\x04", "latin1"))
      ? null
      : // Password-protected Office files use the older container.
        bytes.subarray(0, 4).equals(Buffer.from("d0cf11e0", "hex"))
        ? "encrypted"
        : "unreadable";
  return bytes.includes(0) ? "unreadable" : null;
}
