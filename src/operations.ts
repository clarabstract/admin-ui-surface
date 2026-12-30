// Each operation as the page is told of it, worked out once at setup: none of
// it depends on the caller, who only decides which operations are listed.
import {
  getNamedType,
  getNullableType,
  GraphQLNonNull,
  isInputObjectType,
  isScalarType,
  isSpecifiedScalarType,
  parse,
  TypeInfo,
  visit,
  visitWithTypeInfo,
  type GraphQLArgument,
  type GraphQLField,
  type GraphQLInputField,
  type GraphQLInputObjectType,
  type GraphQLSchema,
} from 'graphql';
import type { JsonValue, ObjectShape, OperationDescription, ResponseShape, ServiceDescription, SpecItem } from 'graphql-command-runner';
import { describeArguments, describeInputType, type JsonSchema } from 'graphql-input-json-schema';
import { needsNothingBut, needsOnlyTheId, recordsTaken } from './records-taken.ts';
import type { References } from './references.ts';
import type { AdminInputField, AdminOperation, AdminUiProblem } from './types.ts';

/** What the framework's scalars and `ID` look like on the way in. */
const WIRE_FORMS: Readonly<Record<string, JsonSchema>> = {
  ID: { type: 'string', pattern: '^[0-7][0-9a-hjkmnp-tv-zA-HJKMNP-TV-Z]{25}$' },
  Date: { type: 'string', format: 'date' },
  DateTime: { type: 'string', format: 'date-time' },
  Decimal: { type: 'string', pattern: '^[+-]?[0-9]+(\\.[0-9]+)?$' },
  Cursor: { type: 'string' },
};

/** The wire form of every scalar of the schema that JSON Schema has none for. One the service declares is any string. */
function wireForms(schema: GraphQLSchema): Record<string, JsonSchema> {
  const own = Object.values(schema.getTypeMap()).filter((type) => isScalarType(type) && !isSpecifiedScalarType(type));
  return { ...Object.fromEntries(own.map((type) => [type.name, { type: 'string' }])), ...WIRE_FORMS };
}

/** One operation, with what listing it takes. */
export interface PreparedOperation {
  readonly source: OperationDescription;
  readonly listed: AdminOperation;
  /** What the answer holds of each object type: every field, or only `id` for one reached as a link. */
  readonly returned: ReadonlyMap<string, ReadonlySet<string>>;
  /** Every input, enum and scalar type it takes, and every enum and scalar type it returns, by name. Built-in scalars included. */
  readonly otherTypes: ReadonlySet<string>;
  /** Whether it finds one record by its ID and returns all that the entity's label needs. */
  readonly findsLabel: boolean;
  /** The entity whose records it lists, page by page and with all that the label needs, and whether it needs a value to do so. */
  readonly lists: { readonly entity: string; readonly needsValue: boolean } | null;
}

/** Every operation, or why some can't be described. */
export function prepareOperations(service: ServiceDescription, references: References): { readonly operations: readonly PreparedOperation[]; readonly problems: readonly AdminUiProblem[] } {
  const scalars = wireForms(service.schema);
  const operations: PreparedOperation[] = [];
  const problems: AdminUiProblem[] = [];
  for (const source of service.operations) {
    const field = rootField(service.schema, source);
    let argumentsSchema: JsonSchema;
    try {
      argumentsSchema = describeArguments(field, { scalars });
    } catch (error) {
      const why = error instanceof Error ? error.message : 'they have no JSON Schema';
      problems.push({ check: 'arguments_not_describable', object: source.name, message: `The arguments of ${source.name} can't be described: ${why}` });
      continue;
    }
    operations.push(prepare(service, source, field, argumentsSchema, references));
  }
  return { operations, problems };
}

function rootField(schema: GraphQLSchema, { kind, name }: OperationDescription): GraphQLField<unknown, unknown> {
  return (kind === 'query' ? schema.getQueryType() : schema.getMutationType())!.getFields()[name]!;
}

function prepare(service: ServiceDescription, source: OperationDescription, field: GraphQLField<unknown, unknown>, argumentsSchema: JsonSchema, references: References): PreparedOperation {
  const { schema } = service;
  const { actsOn, recordIds } = recordsTaken(service, source, field, references);
  const returned = new Map<string, Set<string>>();
  const otherTypes = new Set<string>();
  for (const argument of field.args) addTaken(argument, otherTypes);
  addReturned(source.responseShape, returned, otherTypes);
  return {
    source,
    returned,
    otherTypes,
    findsLabel: source.kind === 'query' && actsOn !== null && needsOnlyTheId(field, actsOn.idPath) && returnsLabel(service, source.responseShape, actsOn.entity, references),
    lists: source.kind === 'query' ? listedRecords(service, source.responseShape, field, references) : null,
    listed: {
      name: source.name,
      kind: source.kind,
      description: source.description,
      effect: source.effect,
      idempotent: source.idempotent,
      document: source.responseDocument,
      aliases: aliasesIn(schema, source.responseDocument),
      arguments: field.args.map((argument) => inputField(argument, argumentsSchema, references.ofArgument(source, argument.name))),
      versionArgument: source.versionArgument,
      argumentsSchema,
      returns: String(field.type),
      responseShape: source.responseShape,
      actsOn,
      recordIds,
    },
  };
}

function addTaken({ type }: GraphQLArgument | GraphQLInputField, names: Set<string>): void {
  const named = getNamedType(type);
  if (names.has(named.name)) return;
  names.add(named.name);
  if (isInputObjectType(named)) for (const field of Object.values(named.getFields())) addTaken(field, names);
}

function addReturned(shape: ResponseShape, objects: Map<string, Set<string>>, names: Set<string>): void {
  const fieldsOf = (type: string) => objects.get(type) ?? objects.set(type, new Set()).get(type)!;
  switch (shape.kind) {
    case 'scalar':
    case 'enum':
      names.add(shape.type);
      return;
    case 'link':
      fieldsOf(shape.type).add('id');
      return;
    case 'list':
      return addReturned(shape.item, objects, names);
    case 'errors':
      for (const member of shape.members) addReturned({ nullable: false, ...member }, objects, names);
      return;
    case 'object':
      fieldsOf(shape.type);
      for (const field of shape.fields) {
        fieldsOf(shape.type).add(field.name);
        addReturned(field.shape, objects, names);
      }
  }
}

/** Whether the object returned has `id` and a field for every property in the label of `entity`. */
function returnsLabel(service: ServiceDescription, shape: ResponseShape | ObjectShape, entity: string, references: References): boolean {
  const label = service.entities.find((e) => e.name === entity)?.label;
  if (shape.kind !== 'object' || !label || !shape.fields.some((field) => field.name === 'id')) return false;
  const shown = new Set<string>();
  for (const field of shape.fields) {
    const item = references.ofMember(shape.type, field.name);
    if (item?.kind === 'property' && item.entity === entity) shown.add(item.property);
  }
  return label.parts.every((part) => part.kind === 'text' || shown.has(part.property));
}

/** What a query lists, if it lists an entity's records as `AdminEntity.listRecords` says. */
function listedRecords(service: ServiceDescription, shape: ResponseShape, field: GraphQLField<unknown, unknown>, references: References): PreparedOperation['lists'] {
  const typeOf = (name: string) => field.args.find((argument) => argument.name === name)?.type;
  const first = typeOf('first');
  // The list starts without an `after`, so one that has to be given is no use.
  if (shape.kind !== 'object' || !first || String(getNullableType(first)) !== 'Int' || String(typeOf('after')) !== 'Cursor') return null;
  const returned = (name: string) => shape.fields.find((f) => f.name === name)?.shape;
  const [items, next] = [returned('items'), returned('next')];
  if (items?.kind !== 'list' || items.item.kind !== 'object' || next?.kind !== 'scalar' || next.type !== 'Cursor') return null;
  const refersTo = references.ofType(items.item.type);
  if (refersTo?.kind !== 'entity' || !returnsLabel(service, items.item, refersTo.entity, references)) return null;
  return { entity: refersTo.entity, needsValue: !needsNothingBut(field.args, 'first', 'after') };
}

/** The fields the generated document gives an alias, each once. */
function aliasesIn(schema: GraphQLSchema, document: string): AdminOperation['aliases'] {
  const aliases = new Map<string, AdminOperation['aliases'][number]>();
  const typeInfo = new TypeInfo(schema);
  visit(
    parse(document),
    visitWithTypeInfo(typeInfo, {
      Field(node) {
        const type = typeInfo.getParentType()?.name;
        if (node.alias && type !== undefined) aliases.set(`${type}.${node.name.value}`, { type, field: node.name.value, responseKey: node.alias.value });
      },
    }),
  );
  return [...aliases.values()];
}

/** An argument or input field. Its default is read from the JSON Schema of what holds it, which has it as it is sent. */
function inputField({ name, type, description }: GraphQLArgument | GraphQLInputField, holder: JsonSchema, refersTo: SpecItem | null): AdminInputField {
  const described = (holder['properties'] as Record<string, JsonSchema> | undefined)?.[name];
  const given = described !== undefined && Object.hasOwn(described, 'default');
  return { name, type: String(type), description: description ?? null, ...(given ? { default: described['default'] as JsonValue } : {}), refersTo };
}

/** The fields of an input type that some operation takes. */
export function inputFields(schema: GraphQLSchema, type: GraphQLInputObjectType, references: References): readonly AdminInputField[] {
  // The fields of a `@oneOf` type have no defaults, and its JSON Schema has no `properties` of its own.
  const described = describeInputType(new GraphQLNonNull(type), { scalars: wireForms(schema) });
  return Object.values(type.getFields()).map((field) => inputField(field, described, references.ofMember(type.name, field.name)));
}
