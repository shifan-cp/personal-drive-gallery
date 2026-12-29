export function validateUploadBatch(files) {
  let total = 0;
  if (!files.length) throw new Error("Choose photos or videos to upload.");
  for (const file of files) {
    const type = file.type?.split(";")[0].trim().toLowerCase();
    if (!/^(image|video)\/[a-z0-9.+-]+$/.test(type) || type === "image/svg" || type === "image/svg+xml") {
      throw new Error("Only photos and videos are allowed. SVG files are unsupported.");
    }
    if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new Error("Remove empty or invalid files.");
    total += file.size;
    if (total > 1024 ** 3) throw new Error("Choose up to 1 GB per batch. Upload the remaining files separately.");
  }
  return total;
}
