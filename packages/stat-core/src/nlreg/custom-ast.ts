/**
 * Safe recursive-descent tokenizer, parser, and AST evaluator for custom
 * mathematical equations and dataframe column formulas.
 *
 * Strictly zero `eval` or `Function` constructor usage.
 * Zero DOM or Node-only imports.
 */

export class CustomExpressionError extends Error {
  readonly position: number;

  constructor(message: string, position: number) {
    super(`${message} (at position ${position})`);
    this.name = 'CustomExpressionError';
    this.position = position;
  }
}

export type TokenKind =
  | 'number'
  | 'ident'
  | 'plus'
  | 'minus'
  | 'star'
  | 'slash'
  | 'caret'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'equals'
  | 'eof';

export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  readonly value?: number;
  readonly position: number;
}

export type BinaryOperator = '+' | '-' | '*' | '/' | '^';
export type UnaryOperator = '+' | '-';

export type AstNode =
  | { readonly type: 'number'; readonly value: number }
  | { readonly type: 'identifier'; readonly name: string }
  | { readonly type: 'unary'; readonly op: UnaryOperator; readonly arg: AstNode }
  | {
      readonly type: 'binary';
      readonly op: BinaryOperator;
      readonly left: AstNode;
      readonly right: AstNode;
    }
  | {
      readonly type: 'call';
      readonly callee: string;
      readonly args: readonly AstNode[];
    };

export interface ParsedExpression {
  readonly source: string;
  readonly lhs?: string;
  readonly ast: AstNode;
  readonly identifiers: readonly string[];
}

interface BuiltinFnSpec {
  readonly minArgs: number;
  readonly maxArgs: number;
  readonly eval: (args: readonly number[]) => number;
}

const FORBIDDEN_IDENTIFIERS: ReadonlySet<string> = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'globalthis',
  'window',
  'self',
  'global',
  'process',
  'eval',
  'function',
  'require',
  'import',
  'this',
  ...Object.getOwnPropertyNames(Object.prototype).map((k) => k.toLowerCase()),
]);

const BUILTIN_FUNCTIONS: Readonly<Record<string, BuiltinFnSpec>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, BuiltinFnSpec>, {
  exp: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.exp(x!) },
  ln: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.log(x!) },
  log: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.log(x!) },
  log10: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.log10(x!) },
  log2: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.log2(x!) },
  sqrt: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.sqrt(x!) },
  abs: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.abs(x!) },
  sin: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.sin(x!) },
  cos: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.cos(x!) },
  tan: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.tan(x!) },
  asin: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.asin(x!) },
  acos: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.acos(x!) },
  atan: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.atan(x!) },
  arcsin: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.asin(x!) },
  arccos: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.acos(x!) },
  arctan: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.atan(x!) },
  sinh: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.sinh(x!) },
  cosh: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.cosh(x!) },
  tanh: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.tanh(x!) },
  sign: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.sign(x!) },
  floor: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.floor(x!) },
  ceil: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.ceil(x!) },
  round: { minArgs: 1, maxArgs: 1, eval: ([x]: readonly number[]) => Math.round(x!) },
  pow: { minArgs: 2, maxArgs: 2, eval: ([a, b]: readonly number[]) => Math.pow(a!, b!) },
  min: {
    minArgs: 1,
    maxArgs: 64,
    eval: (args: readonly number[]) => {
      let m = args[0]!;
      for (let i = 1; i < args.length; i++) {
        const v = args[i]!;
        if (Number.isNaN(v)) return Number.NaN;
        if (v < m) m = v;
      }
      return m;
    },
  },
  max: {
    minArgs: 1,
    maxArgs: 64,
    eval: (args: readonly number[]) => {
      let m = args[0]!;
      for (let i = 1; i < args.length; i++) {
        const v = args[i]!;
        if (Number.isNaN(v)) return Number.NaN;
        if (v > m) m = v;
      }
      return m;
    },
  },
  }),
);

export const BUILTIN_CONSTANTS: Readonly<Record<string, number>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, number>, {
    pi: Math.PI,
    PI: Math.PI,
    e: Math.E,
  }),
);

export const SUPPORTED_FUNCTIONS: readonly string[] = Object.keys(BUILTIN_FUNCTIONS);

const MAX_EXPRESSION_LENGTH = 4096;
const MAX_TOKENS = 1024;
const MAX_AST_DEPTH = 64;

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

/**
 * Tokenize a mathematical expression string into a flat token array ending with `eof`.
 */
export function tokenizeExpression(input: string): Token[] {
  if (typeof input !== 'string') {
    throw new CustomExpressionError('Expression must be a string', 0);
  }
  if (input.length > MAX_EXPRESSION_LENGTH) {
    throw new CustomExpressionError(
      `Expression exceeds maximum length of ${MAX_EXPRESSION_LENGTH} characters`,
      MAX_EXPRESSION_LENGTH,
    );
  }

  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }

    if (tokens.length >= MAX_TOKENS) {
      throw new CustomExpressionError(`Expression exceeds maximum token limit (${MAX_TOKENS})`, i);
    }

    // Number literal (supports integers, decimals, leading dot, and scientific notation e.g. 1.5e-9)
    if (isDigit(ch) || (ch === '.' && i + 1 < n && isDigit(input[i + 1]!))) {
      const start = i;
      while (i < n && isDigit(input[i]!)) i++;
      if (i < n && input[i] === '.') {
        i++;
        while (i < n && isDigit(input[i]!)) i++;
      }
      if (i < n && (input[i] === 'e' || input[i] === 'E')) {
        const expStart = i;
        i++;
        if (i < n && (input[i] === '+' || input[i] === '-')) i++;
        const digitStart = i;
        while (i < n && isDigit(input[i]!)) i++;
        if (i === digitStart) {
          // Not a valid exponent; roll back before 'e'/'E'
          i = expStart;
        }
      }
      const text = input.slice(start, i);
      const value = Number(text);
      if (!Number.isFinite(value)) {
        throw new CustomExpressionError(`Invalid numeric literal "${text}"`, start);
      }
      tokens.push({ kind: 'number', text, value, position: start });
      continue;
    }

    // Identifier
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < n && isIdentPart(input[i]!)) i++;
      const text = input.slice(start, i);
      tokens.push({ kind: 'ident', text, position: start });
      continue;
    }

    // Operators and delimiters
    switch (ch) {
      case '+':
        tokens.push({ kind: 'plus', text: ch, position: i++ });
        break;
      case '-':
      case '\u2212': // Unicode minus sign
        tokens.push({ kind: 'minus', text: '-', position: i++ });
        break;
      case '*':
      case '\u00d7': // Unicode multiplication sign
        if (ch === '*' && i + 1 < n && input[i + 1] === '*') {
          tokens.push({ kind: 'caret', text: '**', position: i });
          i += 2;
        } else {
          tokens.push({ kind: 'star', text: '*', position: i++ });
        }
        break;
      case '/':
      case '\u00f7': // Unicode division sign
        tokens.push({ kind: 'slash', text: '/', position: i++ });
        break;
      case '^':
        tokens.push({ kind: 'caret', text: ch, position: i++ });
        break;
      case '(':
        tokens.push({ kind: 'lparen', text: ch, position: i++ });
        break;
      case ')':
        tokens.push({ kind: 'rparen', text: ch, position: i++ });
        break;
      case ',':
        tokens.push({ kind: 'comma', text: ch, position: i++ });
        break;
      case '=':
        tokens.push({ kind: 'equals', text: ch, position: i++ });
        break;
      default:
        throw new CustomExpressionError(`Unexpected character "${ch}"`, i);
    }
  }

  tokens.push({ kind: 'eof', text: '', position: n });
  return tokens;
}

class ExpressionParser {
  private readonly tokens: readonly Token[];
  private pos = 0;
  private depth = 0;

  constructor(tokens: readonly Token[]) {
    this.tokens = tokens;
  }

  private peek(offset = 0): Token {
    const idx = this.pos + offset;
    return idx < this.tokens.length ? this.tokens[idx]! : this.tokens[this.tokens.length - 1]!;
  }

  private consume(): Token {
    const tok = this.peek();
    if (this.pos < this.tokens.length - 1) {
      this.pos++;
    }
    return tok;
  }

  private expect(kind: TokenKind, expectedLabel: string): Token {
    const tok = this.peek();
    if (tok.kind !== kind) {
      throw new CustomExpressionError(
        `Expected ${expectedLabel}, found "${tok.text || 'end of expression'}"`,
        tok.position,
      );
    }
    return this.consume();
  }

  private enterDepth(position: number): void {
    this.depth++;
    if (this.depth > MAX_AST_DEPTH) {
      throw new CustomExpressionError(
        `Expression nesting exceeds maximum depth (${MAX_AST_DEPTH})`,
        position,
      );
    }
  }

  private leaveDepth(): void {
    this.depth--;
  }

  parseTopLevel(): { lhs?: string; ast: AstNode } {
    let lhs: string | undefined;

    // Optional assignment form: `Y = expr` or `f(x) = expr`
    if (this.peek(0).kind === 'ident' && this.peek(1).kind === 'equals') {
      const lhsTok = this.consume();
      if (FORBIDDEN_IDENTIFIERS.has(lhsTok.text.toLowerCase())) {
        throw new CustomExpressionError(`Forbidden identifier "${lhsTok.text}"`, lhsTok.position);
      }
      lhs = lhsTok.text;
      this.consume(); // '='
    } else if (
      this.peek(0).kind === 'ident' &&
      this.peek(1).kind === 'lparen' &&
      this.peek(2).kind === 'ident' &&
      this.peek(3).kind === 'rparen' &&
      this.peek(4).kind === 'equals'
    ) {
      const fnTok = this.peek(0);
      const argTok = this.peek(2);
      if (
        FORBIDDEN_IDENTIFIERS.has(fnTok.text.toLowerCase()) ||
        FORBIDDEN_IDENTIFIERS.has(argTok.text.toLowerCase())
      ) {
        throw new CustomExpressionError(`Forbidden identifier "${fnTok.text}"`, fnTok.position);
      }
      lhs = `${fnTok.text}(${argTok.text})`;
      this.pos += 5;
    }

    if (this.peek().kind === 'eof') {
      throw new CustomExpressionError('Empty expression', this.peek().position);
    }

    const ast = this.parseAdditive();
    const trailing = this.peek();
    if (trailing.kind !== 'eof') {
      throw new CustomExpressionError(`Unexpected token "${trailing.text}"`, trailing.position);
    }
    return lhs !== undefined ? { lhs, ast } : { ast };
  }

  private parseAdditive(): AstNode {
    let left = this.parseMultiplicative();
    while (this.peek().kind === 'plus' || this.peek().kind === 'minus') {
      const tok = this.consume();
      const op: BinaryOperator = tok.kind === 'plus' ? '+' : '-';
      const right = this.parseMultiplicative();
      left = { type: 'binary', op, left, right };
    }
    return left;
  }

  private parseMultiplicative(): AstNode {
    let left = this.parseUnary();
    while (this.peek().kind === 'star' || this.peek().kind === 'slash') {
      const tok = this.consume();
      const op: BinaryOperator = tok.kind === 'star' ? '*' : '/';
      const right = this.parseUnary();
      left = { type: 'binary', op, left, right };
    }
    return left;
  }

  // Standard mathematical precedence: `-x^2` parses as `-(x^2)`,
  // while `2^-3` parses as `2^(-3)` because parsePower calls parseUnary on the RHS.
  private parseUnary(): AstNode {
    const tok = this.peek();
    if (tok.kind === 'plus' || tok.kind === 'minus') {
      this.consume();
      this.enterDepth(tok.position);
      const arg = this.parseUnary();
      this.leaveDepth();
      const op: UnaryOperator = tok.kind === 'plus' ? '+' : '-';
      return { type: 'unary', op, arg };
    }
    return this.parsePower();
  }

  private parsePower(): AstNode {
    const base = this.parsePrimary();
    if (this.peek().kind === 'caret') {
      const tok = this.consume();
      this.enterDepth(tok.position);
      const exponent = this.parseUnary();
      this.leaveDepth();
      return { type: 'binary', op: '^', left: base, right: exponent };
    }
    return base;
  }

  private parsePrimary(): AstNode {
    const tok = this.peek();

    if (tok.kind === 'number') {
      this.consume();
      return { type: 'number', value: tok.value! };
    }

    if (tok.kind === 'ident') {
      this.consume();
      const lower = tok.text.toLowerCase();
      if (this.peek().kind === 'lparen') {
        const spec = Object.prototype.hasOwnProperty.call(BUILTIN_FUNCTIONS, lower)
          ? BUILTIN_FUNCTIONS[lower]
          : undefined;
        if (!spec) {
          throw new CustomExpressionError(`Unknown function "${tok.text}"`, tok.position);
        }
        this.consume(); // '('
        this.enterDepth(tok.position);
        const args: AstNode[] = [];
        if (this.peek().kind !== 'rparen') {
          args.push(this.parseAdditive());
          while (this.peek().kind === 'comma') {
            this.consume();
            args.push(this.parseAdditive());
          }
        }
        this.expect('rparen', '")"');
        this.leaveDepth();

        if (args.length < spec.minArgs || args.length > spec.maxArgs) {
          const expected =
            spec.minArgs === spec.maxArgs
              ? `${spec.minArgs}`
              : `${spec.minArgs}..${spec.maxArgs}`;
          throw new CustomExpressionError(
            `Function "${tok.text}" expects ${expected} argument(s), got ${args.length}`,
            tok.position,
          );
        }
        return { type: 'call', callee: lower, args };
      }
      if (FORBIDDEN_IDENTIFIERS.has(lower)) {
        throw new CustomExpressionError(`Forbidden identifier "${tok.text}"`, tok.position);
      }
      return { type: 'identifier', name: tok.text };
    }

    if (tok.kind === 'lparen') {
      this.consume();
      this.enterDepth(tok.position);
      const expr = this.parseAdditive();
      this.expect('rparen', '")"');
      this.leaveDepth();
      return expr;
    }

    throw new CustomExpressionError(
      `Expected number, variable, function, or "(", found "${tok.text || 'end of expression'}"`,
      tok.position,
    );
  }
}

function collectIdentifiers(node: AstNode, seen: Set<string>, out: string[]): void {
  switch (node.type) {
    case 'number':
      return;
    case 'identifier':
      if (!seen.has(node.name)) {
        seen.add(node.name);
        out.push(node.name);
      }
      return;
    case 'unary':
      collectIdentifiers(node.arg, seen, out);
      return;
    case 'binary':
      collectIdentifiers(node.left, seen, out);
      collectIdentifiers(node.right, seen, out);
      return;
    case 'call':
      for (const arg of node.args) {
        collectIdentifiers(arg, seen, out);
      }
      return;
  }
}

/**
 * Parse a mathematical expression string into a validated, inspectable AST.
 */
export function parseExpression(input: string): ParsedExpression {
  const trimmed = input.trim();
  const tokens = tokenizeExpression(trimmed);
  const parser = new ExpressionParser(tokens);
  const { lhs, ast } = parser.parseTopLevel();
  const identifiers: string[] = [];
  collectIdentifiers(ast, new Set<string>(), identifiers);
  return {
    source: trimmed,
    ...(lhs !== undefined ? { lhs } : {}),
    ast,
    identifiers,
  };
}

/**
 * Extract free parameter names from a parsed expression in order of first appearance,
 * excluding built-in constants (`pi`, `PI`, `e`) and independent variables (default: `x`, `X`).
 */
export function extractParameterNames(
  parsed: ParsedExpression,
  independentVars: readonly string[] = ['x', 'X'],
): string[] {
  const excluded = new Set<string>(independentVars);
  const params: string[] = [];
  for (const name of parsed.identifiers) {
    if (excluded.has(name)) continue;
    if (Object.prototype.hasOwnProperty.call(BUILTIN_CONSTANTS, name)) continue;
    params.push(name);
  }
  return params;
}

/**
 * Evaluate an AST node against a variable environment without `eval` or `Function`.
 */
export function evaluateAst(
  node: AstNode,
  variables: Readonly<Record<string, number>>,
): number {
  switch (node.type) {
    case 'number':
      return node.value;
    case 'identifier': {
      if (Object.prototype.hasOwnProperty.call(variables, node.name)) {
        return variables[node.name]!;
      }
      if (Object.prototype.hasOwnProperty.call(BUILTIN_CONSTANTS, node.name)) {
        return BUILTIN_CONSTANTS[node.name]!;
      }
      return Number.NaN;
    }
    case 'unary': {
      const v = evaluateAst(node.arg, variables);
      return node.op === '-' ? -v : v;
    }
    case 'binary': {
      const l = evaluateAst(node.left, variables);
      const r = evaluateAst(node.right, variables);
      switch (node.op) {
        case '+':
          return l + r;
        case '-':
          return l - r;
        case '*':
          return l * r;
        case '/':
          return l / r;
        case '^':
          return Math.pow(l, r);
      }
    }
    case 'call': {
      const fn = Object.prototype.hasOwnProperty.call(BUILTIN_FUNCTIONS, node.callee)
        ? BUILTIN_FUNCTIONS[node.callee]
        : undefined;
      if (!fn) return Number.NaN;
      const evaluatedArgs = new Array<number>(node.args.length);
      for (let i = 0; i < node.args.length; i++) {
        evaluatedArgs[i] = evaluateAst(node.args[i]!, variables);
      }
      return fn.eval(evaluatedArgs);
    }
  }
}

/**
 * Convenience helper to parse and immediately evaluate an expression.
 */
export function evaluateExpression(
  input: string,
  variables: Readonly<Record<string, number>>,
): number {
  return evaluateAst(parseExpression(input).ast, variables);
}

/**
 * Compile a parsed expression into a reusable fast evaluator bound to ordered
 * parameter names and an independent variable (default `'x'`).
 */
export function compileAstEvaluator(
  parsed: ParsedExpression,
  parameterNames: readonly string[],
  independentVar = 'x',
): (x: number, params: ArrayLike<number>) => number {
  const env: Record<string, number> = Object.create(null) as Record<string, number>;
  const ast = parsed.ast;
  const altIndep =
    independentVar === 'x' ? 'X' : independentVar === 'X' ? 'x' : null;
  const pLen = parameterNames.length;

  return (x: number, params: ArrayLike<number>): number => {
    env[independentVar] = x;
    if (altIndep !== null) {
      env[altIndep] = x;
    }
    for (let i = 0; i < pLen; i++) {
      env[parameterNames[i]!] = params[i]!;
    }
    return evaluateAst(ast, env);
  };
}
