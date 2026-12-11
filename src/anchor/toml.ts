// Minimal TOML subset parser, enough for Anchor.toml (Anchor 0.29-0.31).
// Supported: comments, [table] / [a.b] / [a."quoted"] headers, [[array.of.tables]] headers,
// bare/quoted/dotted keys, basic and literal strings, integers (decimal, hex, octal, binary,
// with "_"), floats, booleans, arrays (multi-line, trailing comma) and inline tables. CRLF and LF.
// Rejected with a TomlError naming the line: multi-line strings, dates/times.

export type TomlValue = string | number | boolean | TomlValue[] | { [key: string]: TomlValue };

type TomlTable = { [key: string]: TomlValue };

export class TomlError extends Error {
  line: number;

  constructor(message: string, line: number) {
    super(`TOML error at line ${line}: ${message}`);
    this.name = "TomlError";
    this.line = line;
  }
}

const BARE_KEY = /[A-Za-z0-9_-]/;

function isTable(value: TomlValue | undefined): value is TomlTable {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function setOwn(table: TomlTable, key: string, value: TomlValue): void {
  // defineProperty avoids the __proto__ setter on plain objects.
  Object.defineProperty(table, key, { value, enumerable: true, writable: true, configurable: true });
}

class Parser {
  private readonly src: string;
  private pos = 0;
  private readonly root: TomlTable = {};
  private current: TomlTable;
  // Tables created by a [header], by dotted keys, and inline tables (closed for extension).
  private readonly headerTables = new WeakSet<TomlTable>();
  private readonly dottedTables = new WeakSet<TomlTable>();
  private readonly closedTables = new WeakSet<TomlTable>();
  // Arrays created by [[header]] (extensible); static arrays from values are not.
  private readonly arrayTables = new WeakSet<TomlValue[]>();

  constructor(text: string) {
    this.src = text.replace(/\r\n/g, "\n");
    this.current = this.root;
  }

  private line(at: number = this.pos): number {
    let n = 1;
    for (let i = 0; i < at && i < this.src.length; i++) if (this.src[i] === "\n") n++;
    return n;
  }

  private fail(message: string, at: number = this.pos): never {
    throw new TomlError(message, this.line(at));
  }

  private peek(offset = 0): string | undefined {
    return this.src[this.pos + offset];
  }

  private skipSpaces(): void {
    while (this.peek() === " " || this.peek() === "\t") this.pos++;
  }

  private skipComment(): void {
    if (this.peek() !== "#") return;
    while (this.pos < this.src.length && this.peek() !== "\n") {
      const c = this.src.charCodeAt(this.pos);
      if ((c < 0x20 && c !== 0x09) || c === 0x7f) this.fail("control character in comment");
      this.pos++;
    }
  }

  /** Skips spaces, comments and newlines (used inside arrays and inline tables). */
  private skipBlank(): void {
    for (;;) {
      this.skipSpaces();
      if (this.peek() === "#") this.skipComment();
      if (this.peek() === "\n") {
        this.pos++;
        continue;
      }
      return;
    }
  }

  /** After a statement: only spaces, an optional comment and a newline/EOF may follow. */
  private endOfLine(): void {
    this.skipSpaces();
    this.skipComment();
    if (this.pos >= this.src.length) return;
    if (this.peek() === "\n") {
      this.pos++;
      return;
    }
    if (this.peek() === "\r") this.fail("bare carriage return");
    this.fail(`unexpected character "${this.peek()}" after value`);
  }

  parse(): TomlTable {
    while (this.pos < this.src.length) {
      this.skipSpaces();
      const c = this.peek();
      if (c === undefined) break;
      if (c === "#") {
        this.skipComment();
        this.endOfLine();
      } else if (c === "\n") {
        this.pos++;
      } else if (c === "\r") {
        this.fail("bare carriage return");
      } else if (c === "[") {
        this.parseHeader();
        this.endOfLine();
      } else {
        this.parseKeyValue(this.current);
        this.endOfLine();
      }
    }
    return this.root;
  }

  private parseHeader(): void {
    const start = this.pos;
    this.pos++; // [
    const isArray = this.peek() === "[";
    if (isArray) this.pos++;
    this.skipSpaces();
    const path = this.parseKeyPath();
    this.skipSpaces();
    if (isArray) {
      if (this.peek() !== "]" || this.peek(1) !== "]") this.fail('expected "]]" to close array of tables header');
      this.pos += 2;
    } else {
      if (this.peek() !== "]") this.fail('expected "]" to close table header');
      this.pos++;
    }
    const name = path.join(".");

    let table = this.root;
    for (let i = 0; i < path.length - 1; i++) {
      const key = path[i] as string;
      const existing = Object.hasOwn(table, key) ? table[key] : undefined;
      if (existing === undefined) {
        const created: TomlTable = {};
        setOwn(table, key, created);
        table = created;
      } else if (Array.isArray(existing) && this.arrayTables.has(existing)) {
        // Sub-tables of an array of tables refer to its last element.
        table = existing[existing.length - 1] as TomlTable;
      } else if (isTable(existing) && !this.closedTables.has(existing)) {
        table = existing;
      } else {
        this.fail(`key "${path.slice(0, i + 1).join(".")}" is already defined and is not a table`, start);
      }
    }

    const key = path[path.length - 1] as string;
    const existing = Object.hasOwn(table, key) ? table[key] : undefined;
    if (isArray) {
      const element: TomlTable = {};
      this.headerTables.add(element);
      if (existing === undefined) {
        const array: TomlValue[] = [element];
        this.arrayTables.add(array);
        setOwn(table, key, array);
      } else if (Array.isArray(existing) && this.arrayTables.has(existing)) {
        existing.push(element);
      } else {
        this.fail(`cannot define array of tables [[${name}]]: key "${name}" is already defined as ${isTable(existing) ? "a table" : "a value"}`, start);
      }
      this.current = element;
      return;
    }

    if (existing === undefined) {
      const created: TomlTable = {};
      setOwn(table, key, created);
      this.headerTables.add(created);
      this.current = created;
      return;
    }
    if (Array.isArray(existing) && this.arrayTables.has(existing)) {
      this.fail(`cannot define table [${name}]: key "${name}" is already an array of tables`, start);
    }
    if (!isTable(existing) || this.closedTables.has(existing)) {
      this.fail(`key "${name}" is already defined and is not a table`, start);
    }
    if (this.headerTables.has(existing) || this.dottedTables.has(existing)) {
      this.fail(`duplicate table [${name}]`, start);
    }
    this.headerTables.add(existing);
    this.current = existing;
  }

  private parseKeyPath(): string[] {
    const keys = [this.parseKey()];
    for (;;) {
      this.skipSpaces();
      if (this.peek() !== ".") return keys;
      this.pos++;
      this.skipSpaces();
      keys.push(this.parseKey());
    }
  }

  private parseKey(): string {
    const c = this.peek();
    if (c === '"') {
      if (this.src.startsWith('"""', this.pos)) this.fail("multi-line strings are not supported as keys");
      return this.parseBasicString();
    }
    if (c === "'") {
      if (this.src.startsWith("'''", this.pos)) this.fail("multi-line strings are not supported as keys");
      return this.parseLiteralString();
    }
    const start = this.pos;
    while (this.peek() !== undefined && BARE_KEY.test(this.peek() as string)) this.pos++;
    if (this.pos === start) {
      this.fail(c === undefined || c === "\n" ? "expected a key" : `invalid character "${c}" in key`);
    }
    return this.src.slice(start, this.pos);
  }

  private parseKeyValue(target: TomlTable): void {
    const start = this.pos;
    const path = this.parseKeyPath();
    this.skipSpaces();
    if (this.peek() !== "=") this.fail(`expected "=" after key "${path.join(".")}"`);
    this.pos++;
    this.skipSpaces();
    const value = this.parseValue();

    let table = target;
    for (let i = 0; i < path.length - 1; i++) {
      const key = path[i] as string;
      const existing = Object.hasOwn(table, key) ? table[key] : undefined;
      if (existing === undefined) {
        const created: TomlTable = {};
        setOwn(table, key, created);
        this.dottedTables.add(created);
        table = created;
      } else if (isTable(existing) && !this.closedTables.has(existing) && !this.headerTables.has(existing)) {
        table = existing;
      } else {
        this.fail(`cannot extend key "${path.slice(0, i + 1).join(".")}"`, start);
      }
    }
    const lastKey = path[path.length - 1] as string;
    if (Object.hasOwn(table, lastKey)) this.fail(`duplicate key "${path.join(".")}"`, start);
    setOwn(table, lastKey, value);
  }

  private parseValue(): TomlValue {
    const c = this.peek();
    if (c === '"') {
      if (this.src.startsWith('"""', this.pos)) this.fail("multi-line strings are not supported");
      return this.parseBasicString();
    }
    if (c === "'") {
      if (this.src.startsWith("'''", this.pos)) this.fail("multi-line strings are not supported");
      return this.parseLiteralString();
    }
    if (c === "[") return this.parseArray();
    if (c === "{") return this.parseInlineTable();
    if (c === undefined || c === "\n" || c === "#") this.fail("expected a value");
    return this.parseScalar();
  }

  private parseBasicString(): string {
    const start = this.pos;
    this.pos++; // "
    let out = "";
    for (;;) {
      const c = this.peek();
      if (c === undefined || c === "\n") this.fail("unterminated string", start);
      this.pos++;
      if (c === '"') return out;
      if (c === "\\") {
        const e = this.peek();
        this.pos++;
        switch (e) {
          case "n": out += "\n"; break;
          case "t": out += "\t"; break;
          case "r": out += "\r"; break;
          case "b": out += "\b"; break;
          case "f": out += "\f"; break;
          case '"': out += '"'; break;
          case "\\": out += "\\"; break;
          case "u":
          case "U": {
            const len = e === "u" ? 4 : 8;
            const hex = this.src.slice(this.pos, this.pos + len);
            if (!new RegExp(`^[0-9A-Fa-f]{${len}}$`).test(hex)) this.fail(`invalid \\${e} escape`);
            const code = Number.parseInt(hex, 16);
            if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) this.fail("invalid unicode scalar in escape");
            out += String.fromCodePoint(code);
            this.pos += len;
            break;
          }
          default:
            this.fail(`invalid escape sequence "\\${e ?? ""}"`, this.pos - 2);
        }
        continue;
      }
      const code = c.charCodeAt(0);
      if ((code < 0x20 && code !== 0x09) || code === 0x7f) this.fail("control character in string", this.pos - 1);
      out += c;
    }
  }

  private parseLiteralString(): string {
    const start = this.pos;
    this.pos++; // '
    const end = this.src.indexOf("'", this.pos);
    const nl = this.src.indexOf("\n", this.pos);
    if (end === -1 || (nl !== -1 && nl < end)) this.fail("unterminated literal string", start);
    const out = this.src.slice(this.pos, end);
    this.pos = end + 1;
    return out;
  }

  private parseArray(): TomlValue[] {
    const start = this.pos;
    this.pos++; // [
    const out: TomlValue[] = [];
    for (;;) {
      this.skipBlank();
      if (this.peek() === undefined) this.fail("unterminated array", start);
      if (this.peek() === "]") {
        this.pos++;
        return out;
      }
      out.push(this.parseValue());
      this.skipBlank();
      const c = this.peek();
      if (c === ",") {
        this.pos++;
      } else if (c === "]") {
        this.pos++;
        return out;
      } else {
        this.fail(c === undefined ? "unterminated array" : `expected "," or "]" in array, found "${c}"`, c === undefined ? start : this.pos);
      }
    }
  }

  private parseInlineTable(): TomlTable {
    const start = this.pos;
    this.pos++; // {
    const table: TomlTable = {};
    for (;;) {
      this.skipBlank();
      if (this.peek() === undefined) this.fail("unterminated inline table", start);
      if (this.peek() === "}") {
        this.pos++;
        break;
      }
      this.parseKeyValue(table);
      this.skipBlank();
      const c = this.peek();
      if (c === ",") {
        this.pos++;
      } else if (c === "}") {
        this.pos++;
        break;
      } else {
        this.fail(c === undefined ? "unterminated inline table" : `expected "," or "}" in inline table, found "${c}"`, c === undefined ? start : this.pos);
      }
    }
    this.closeDeep(table);
    return table;
  }

  private closeDeep(table: TomlTable): void {
    this.closedTables.add(table);
    for (const v of Object.values(table)) if (isTable(v)) this.closeDeep(v);
  }

  private parseScalar(): TomlValue {
    const start = this.pos;
    while (this.peek() !== undefined && /[0-9A-Za-z_+\-.:]/.test(this.peek() as string)) this.pos++;
    const token = this.src.slice(start, this.pos);
    if (token === "") this.fail(`unexpected character "${this.peek()}"`);
    if (token === "true") return true;
    if (token === "false") return false;
    if (/^\d{4}-\d{2}-\d{2}/.test(token) || /^\d{2}:\d{2}/.test(token)) {
      this.fail("dates and times are not supported", start);
    }
    if (/^[+-]?inf$/.test(token)) return token.startsWith("-") ? -Infinity : Infinity;
    if (/^[+-]?nan$/.test(token)) return Number.NaN;

    let value: number | undefined;
    if (/^0x[0-9A-Fa-f](_?[0-9A-Fa-f])*$/.test(token)) value = Number.parseInt(token.slice(2).replace(/_/g, ""), 16);
    else if (/^0o[0-7](_?[0-7])*$/.test(token)) value = Number.parseInt(token.slice(2).replace(/_/g, ""), 8);
    else if (/^0b[01](_?[01])*$/.test(token)) value = Number.parseInt(token.slice(2).replace(/_/g, ""), 2);
    else if (/^[+-]?(0|[1-9](_?\d)*)$/.test(token)) value = Number(token.replace(/_/g, ""));
    else if (/^[+-]?(0|[1-9](_?\d)*)(\.\d(_?\d)*)?([eE][+-]?\d(_?\d)*)?$/.test(token)) {
      return Number(token.replace(/_/g, ""));
    }
    if (value === undefined) this.fail(`invalid value "${token}"`, start);
    if (!Number.isSafeInteger(value)) this.fail(`integer "${token}" is out of the supported range`, start);
    return value === 0 ? 0 : value; // normalize -0
  }
}

export function parseToml(text: string): Record<string, TomlValue> {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return new Parser(src).parse();
}
