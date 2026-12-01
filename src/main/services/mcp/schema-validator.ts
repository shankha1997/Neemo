export interface JsonSchemaProperty {
  readonly type?: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  readonly description?: string;
  readonly enum?: readonly (string | number | boolean)[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly default?: unknown;
  readonly items?: JsonSchemaProperty;
  readonly properties?: Record<string, JsonSchemaProperty>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly anyOf?: readonly JsonSchemaProperty[];
}

export interface JsonObjectSchema {
  readonly type: 'object';
  readonly properties: Record<string, JsonSchemaProperty>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export type SchemaValidationResult<T = Record<string, unknown>> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly string[] };

/**
 * Zero-dependency JSON-Schema runtime validator.
 */
export function validateAgainstSchema<T = Record<string, unknown>>(
  schema: JsonObjectSchema,
  input: unknown
): SchemaValidationResult<T> {
  const errors: string[] = [];
  const normalized = validateNode(schema, input ?? {}, '$', errors);
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: normalized as T };
}

function validateNode(
  schema: JsonSchemaProperty,
  value: unknown,
  path: string,
  errors: string[]
): unknown {
  if (schema.anyOf && schema.anyOf.length > 0) {
    for (const branch of schema.anyOf) {
      const branchErrors: string[] = [];
      const res = validateNode(branch, value, path, branchErrors);
      if (branchErrors.length === 0) return res;
    }
    errors.push(`${path} does not match any allowed schema variant`);
    return value;
  }

  if (value === undefined) {
    return schema.default;
  }

  if (schema.enum && !schema.enum.includes(value as string | number | boolean)) {
    errors.push(`${path} must be one of [${schema.enum.join(', ')}]`);
    return value;
  }

  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') {
        errors.push(`${path} must be a string`);
        return value;
      }
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        errors.push(`${path} must have length >= ${schema.minLength}`);
      }
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        errors.push(`${path} must have length <= ${schema.maxLength}`);
      }
      if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
        errors.push(`${path} does not match pattern ${schema.pattern}`);
      }
      return value;
    }
    case 'integer':
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push(`${path} must be a finite ${schema.type}`);
        return value;
      }
      if (schema.type === 'integer' && !Number.isInteger(value)) {
        errors.push(`${path} must be an integer`);
      }
      if (schema.minimum !== undefined && value < schema.minimum) {
        errors.push(`${path} must be >= ${schema.minimum}`);
      }
      if (schema.maximum !== undefined && value > schema.maximum) {
        errors.push(`${path} must be <= ${schema.maximum}`);
      }
      return value;
    }
    case 'boolean': {
      if (typeof value !== 'boolean') {
        errors.push(`${path} must be a boolean`);
      }
      return value;
    }
    case 'array': {
      if (!Array.isArray(value)) {
        errors.push(`${path} must be an array`);
        return value;
      }
      if (schema.items) {
        return value.map((item, idx) => validateNode(schema.items!, item, `${path}[${idx}]`, errors));
      }
      return value;
    }
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        errors.push(`${path} must be an object`);
        return value;
      }
      const record = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      const props = schema.properties ?? {};

      for (const reqKey of schema.required ?? []) {
        if (record[reqKey] === undefined) {
          errors.push(`${path}.${reqKey} is required`);
        }
      }

      for (const [k, propSchema] of Object.entries(props)) {
        const val = record[k];
        if (val !== undefined) {
          out[k] = validateNode(propSchema, val, `${path}.${k}`, errors);
        } else if (propSchema.default !== undefined) {
          out[k] = propSchema.default;
        }
      }

      for (const [k, v] of Object.entries(record)) {
        if (k in props) continue;
        if (schema.additionalProperties === false) {
          errors.push(`${path}.${k} is not an allowed property`);
        } else {
          out[k] = v;
        }
      }
      return out;
    }
    default:
      return value;
  }
}

