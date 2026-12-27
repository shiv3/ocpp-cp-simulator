/**
 * The prepared statements of a database by their text, so that each is compiled
 * once. The texts are a fixed set, with their values bound as parameters. Bun's
 * own `query` cache holds 20 texts, fewer than a station uses (its size is not
 * ours to set for other users of the module).
 */
export class KeptStatements<Statement> {
  private readonly byText = new Map<string, Statement>();

  constructor(private readonly prepare: (sql: string) => Statement) {}

  of(sql: string): Statement {
    let statement = this.byText.get(sql);
    if (statement === undefined) {
      statement = this.prepare(sql);
      this.byText.set(sql, statement);
    }
    return statement;
  }

  /** Forget them all: after the migrations, whose texts run once, and when the
   *  database closes. */
  clear(release?: (statement: Statement) => void): void {
    if (release) this.byText.forEach(release);
    this.byText.clear();
  }
}
