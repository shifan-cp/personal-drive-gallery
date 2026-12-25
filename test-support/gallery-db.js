import { readdirSync, readFileSync } from "node:fs";

export function applyGalleryMigrations(db) {
  const directory = new URL("../migrations/", import.meta.url);
  const files = readdirSync(directory).filter(file => file.endsWith(".sql")).sort();
  for (const file of files) db.exec(readFileSync(new URL(file, directory), "utf8"));
}
