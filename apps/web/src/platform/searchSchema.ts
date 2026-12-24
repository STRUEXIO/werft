/**
 * F13 (start package): the few checks the router needs for search parameters, with zod's behaviour for exactly this
 * subset – `object` (unknown keys dropped), `string` with `regex`/`max`/`uuid`, `enum`, `literal`, `optional`,
 * `catch`. Full zod stays out of the entry chunk (it costs about 25 kB gzip there); forms and lazily loaded views keep
 * using zod. An invalid value without `catch` throws, as `parse` in zod does.
 */
type Result<T> = { ok: true; value: T } | { ok: false };
const fail = { ok: false } as const;

export class Schema<T> {
  constructor(protected readonly run: (v: unknown) => Result<T>) {}
  parse(v: unknown): T {
    const r = this.run(v);
    if (!r.ok) throw new Error('Invalid search parameter');
    return r.value;
  }
  safe(v: unknown): Result<T> {
    return this.run(v);
  }
  optional(): Schema<T | undefined> {
    return new Schema<T | undefined>((v) => (v === undefined ? { ok: true, value: undefined } : this.run(v)));
  }
  catch<C>(fallback: C): Schema<T | C> {
    return new Schema<T | C>((v) => {
      const r = this.run(v);
      return r.ok ? r : { ok: true, value: fallback };
    });
  }
}

/** zod 4: RFC 9562 UUID (versions 1–8, variant 10xx) plus the nil and max UUID */
const UUID = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;

class StringSchema extends Schema<string> {
  private add(test: (s: string) => boolean): StringSchema {
    return new StringSchema((v) => {
      const r = this.run(v);
      return r.ok && test(r.value) ? r : fail;
    });
  }
  regex(re: RegExp): StringSchema {
    return this.add((s) => {
      re.lastIndex = 0;
      return re.test(s);
    });
  }
  max(n: number): StringSchema {
    return this.add((s) => s.length <= n);
  }
  uuid(): StringSchema {
    return this.add((s) => UUID.test(s));
  }
}

type Out<S> = S extends Schema<infer T> ? T : never;
type Simplify<T> = { [K in keyof T]: T[K] } & {};
type ObjectOut<S extends Record<string, Schema<unknown>>> = Simplify<
  { [K in keyof S as undefined extends Out<S[K]> ? K : never]?: Out<S[K]> } & { [K in keyof S as undefined extends Out<S[K]> ? never : K]: Out<S[K]> }
>;

export const z = {
  string: () => new StringSchema((v) => (typeof v === 'string' ? { ok: true, value: v } : fail)),
  enum: <const T extends readonly string[]>(values: T) =>
    new Schema<T[number]>((v) => (typeof v === 'string' && (values as readonly string[]).includes(v) ? { ok: true, value: v as T[number] } : fail)),
  literal: <const T extends string>(value: T) => new Schema<T>((v) => (v === value ? { ok: true, value } : fail)),
  object: <S extends Record<string, Schema<unknown>>>(shape: S) =>
    new Schema<ObjectOut<S>>((v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return fail;
      const out: Record<string, unknown> = {};
      for (const [k, s] of Object.entries(shape)) {
        const r = s.safe((v as Record<string, unknown>)[k]);
        if (!r.ok) return fail;
        if (r.value !== undefined) out[k] = r.value;
      }
      return { ok: true, value: out as ObjectOut<S> };
    }),
};
