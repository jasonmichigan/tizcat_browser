// What the server tests share to run Workers' code in Node with no network
// and no Cloudflare: a stand-in for "cloudflare:workers", and D1 on an
// in-memory SQLite database made from the account migrations.
// (Node 22.15 or newer: node:sqlite and module.registerHooks.)
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";

// Workers import "cloudflare:workers"; in Node it is a small stand-in.
// Imported before the Workers' modules, so the hook is in place first.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript,export class WorkerEntrypoint{constructor(ctx,env){this.ctx=ctx;this.env=env;}}",
        shortCircuit: true,
      };
    }
    return next(specifier, context);
  },
});

class Statement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    return new Statement(this.db, this.sql, params);
  }
  async first() {
    return this.db.prepare(this.sql).get(...this.params) ?? null;
  }
  async all() {
    return { results: this.db.prepare(this.sql).all(...this.params) };
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.params);
    return { meta: { changes: Number(r.changes) } };
  }
}

export class D1 {
  constructor() {
    this.db = new DatabaseSync(":memory:");
    const dir = new URL("../account/migrations/", import.meta.url);
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
      this.db.exec(readFileSync(new URL(f, dir), "utf8"));
    }
  }
  prepare(sql) {
    return new Statement(this.db, sql);
  }
  async batch(statements) {
    this.db.exec("BEGIN");
    try {
      const out = [];
      for (const s of statements) {
        out.push(/^\s*SELECT/i.test(s.sql) ? await s.all() : { ...(await s.run()), results: [] });
      }
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  row(sql, ...params) {
    return this.db.prepare(sql).get(...params) ?? null;
  }
}
