import { readdirSync, readFileSync } from "node:fs";

export function localD1(db) {
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      const bind = (...values) => {
        const args = /\?\d/.test(sql) && values.length
          ? [Object.fromEntries(values.map((value, i) => ["?" + (i + 1), value]))] : values;
        return {
          all: () => ({ results: statement.all(...args) }),
          first: () => statement.get(...args),
          run: () => ({ meta: statement.run(...args) })
        };
      };
      return { bind, ...bind() };
    },
    batch: statements => statements.map(statement => statement.all())
  };
}

export function applyGalleryMigrations(db) {
  const directory = new URL("../migrations/", import.meta.url);
  const files = readdirSync(directory).filter(file => file.endsWith(".sql")).sort();
  for (const file of files) db.exec(readFileSync(new URL(file, directory), "utf8"));
}
