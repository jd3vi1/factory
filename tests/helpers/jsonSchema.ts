/** Just enough of JSON Schema to check samples against schema.json without a dependency. */
type Schema = Record<string, unknown>;

export function accepts(root: Schema, value: unknown, schema: Schema = root): boolean {
  const s = schema as {
    $ref?: string; type?: string; enum?: unknown[]; properties?: Record<string, Schema>; required?: string[];
    additionalProperties?: Schema | boolean; propertyNames?: Schema; items?: Schema; prefixItems?: Schema[]; minItems?: number;
    minLength?: number; pattern?: string; minimum?: number; maximum?: number; exclusiveMinimum?: number;
  };
  const check = (v: unknown, sub: Schema) => accepts(root, v, sub);
  if (s.$ref && !check(value, (root.$defs as Record<string, Schema>)[s.$ref.split('/').at(-1)!]!)) return false;
  if (s.enum && !s.enum.includes(value)) return false;
  const object = typeof value === 'object' && value !== null && !Array.isArray(value);
  if (s.type === 'object' && !object) return false;
  if (s.type === 'array' && !Array.isArray(value)) return false;
  if (s.type === 'string' && typeof value !== 'string') return false;
  if (s.type === 'boolean' && typeof value !== 'boolean') return false;
  if (s.type === 'integer' && !Number.isInteger(value)) return false;
  if (s.type === 'number' && typeof value !== 'number') return false;
  if (typeof value === 'string') {
    if (s.minLength !== undefined && value.length < s.minLength) return false;
    if (s.pattern && !new RegExp(s.pattern).test(value)) return false;
  }
  if (typeof value === 'number') {
    if (s.minimum !== undefined && value < s.minimum) return false;
    if (s.maximum !== undefined && value > s.maximum) return false;
    if (s.exclusiveMinimum !== undefined && value <= s.exclusiveMinimum) return false;
  }
  if (Array.isArray(value)) {
    if (s.minItems !== undefined && value.length < s.minItems) return false;
    return value.every((item, i) => {
      const sub = s.prefixItems?.[i] ?? s.items;
      return !sub || check(item, sub);
    });
  }
  if (object) {
    if (s.required?.some((key) => !Object.hasOwn(value, key))) return false;
    return Object.entries(value).every(([key, item]) => {
      if (s.propertyNames && !check(key, s.propertyNames)) return false;
      const sub = s.properties?.[key];
      if (sub) return check(item, sub);
      if (s.additionalProperties === false) return false;
      return typeof s.additionalProperties !== 'object' || check(item, s.additionalProperties);
    });
  }
  return true;
}
