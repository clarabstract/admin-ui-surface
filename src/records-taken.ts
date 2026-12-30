// Which record an operation acts on, and where in its arguments the IDs of
// records go. `AdminOperation`'s `actsOn` and `recordIds` have the rules.
import { getDirectiveValues, getNamedType, getNullableType, isInputObjectType, isListType, isNonNullType, isObjectType, type GraphQLArgument, type GraphQLField, type GraphQLInputField, type GraphQLSchema } from 'graphql';
import type { OperationDescription, ServiceDescription, SpecItem } from 'graphql-command-runner';
import type { References } from './references.ts';
import type { AdminOperation } from './types.ts';

type ActsOn = NonNullable<AdminOperation['actsOn']>;
type IdPath = ActsOn['idPath'];

/** One value an operation takes, with what it refers to. */
interface Taken {
  readonly path: IdPath;
  readonly value: GraphQLArgument | GraphQLInputField;
  readonly refersTo: SpecItem | null;
  /** Whether it is a list, or anything on the way to it is. */
  readonly inList: boolean;
}

/** Whether the value has a `@spec` `path`, also to something that is no `SpecItem`, for which `refersTo` is null too. */
function hasSpecPath(schema: GraphQLSchema, { astNode }: Taken['value']): boolean {
  const spec = schema.getDirective('spec');
  return Boolean(spec && astNode && typeof getDirectiveValues(spec, astNode)?.['path'] === 'string');
}

/** The entity `operation` acts on one record of, if the schema and the entity specs say. */
function entityActedOn(operation: OperationDescription, field: GraphQLField<unknown, unknown>, references: References): string | undefined {
  if (operation.kind === 'query') {
    const returned = getNullableType(field.type);
    const item = isObjectType(returned) ? references.ofType(returned.name) : null;
    return item?.kind === 'entity' ? item.entity : undefined;
  }
  const named = new Set([...operation.performs.map((t) => t.entity), ...operation.changes.map((p) => p.entity), ...operation.removes]);
  const [entity] = named;
  return named.size === 1 && !operation.creates.includes(entity!) ? entity : undefined;
}

/** Every argument, and every field below one at any depth, in schema order. Only for input types that don't hold themselves. */
function* valuesTaken(operation: OperationDescription, field: GraphQLField<unknown, unknown>, references: References): Generator<Taken> {
  const below = function* (path: IdPath, value: Taken['value'], refersTo: SpecItem | null, listAbove: boolean): Generator<Taken> {
    const inList = listAbove || isListType(getNullableType(value.type));
    yield { path, value, refersTo, inList };
    const type = getNamedType(value.type);
    if (!isInputObjectType(type)) return;
    for (const inner of Object.values(type.getFields())) yield* below([...path, inner.name], inner, references.ofMember(type.name, inner.name), inList);
  };
  for (const value of field.args) yield* below([value.name], value, references.ofArgument(operation, value.name), false);
}

export function recordsTaken(service: ServiceDescription, operation: OperationDescription, field: GraphQLField<unknown, unknown>, references: References): Pick<AdminOperation, 'actsOn' | 'recordIds'> {
  const entity = entityActedOn(operation, field, references);
  const ids = [...valuesTaken(operation, field, references)].filter(({ value }) => getNamedType(value.type).name === 'ID');
  const single = ids.filter(({ value, inList }) => !inList && isNonNullType(value.type));
  const bare = entity === undefined ? [] : single.filter(({ value, refersTo }) => value.name === 'id' && refersTo === null && !hasSpecPath(service.schema, value));
  const marked = single.filter(({ refersTo }) => refersTo?.kind === 'entity' && refersTo.entity === entity);
  const record = recordActedOn(marked, bare);
  return {
    actsOn: entity !== undefined && record ? { entity, idPath: record.path, allowedIn: allowedIn(service, operation, entity) } : null,
    recordIds: ids.flatMap((taken) => {
      // Where `actsOn` puts the ID is a bare `id` or refers to the entity, so these two cover it.
      const of = bare.includes(taken) ? entity : entityReferredTo(service, taken.refersTo);
      return of === undefined ? [] : [{ entity: of, path: taken.path, inList: taken.inList }];
    }),
  };
}

/** The value that takes the ID of the record acted on, when it is clear which that is. */
function recordActedOn(marked: readonly Taken[], bare: readonly Taken[]): Taken | undefined {
  if (marked.length === 0) return bare.length === 1 ? bare[0] : undefined;
  if (bare.length > 0) return undefined;
  if (marked.length === 1) return marked[0];
  const named = marked.filter(({ value }) => value.name === 'id');
  return named.length === 1 ? named[0] : undefined;
}

/** The entity whose ID a value takes when it refers to this: the entity itself, or the one a link property links to. */
function entityReferredTo(service: ServiceDescription, refersTo: SpecItem | null): string | undefined {
  if (refersTo?.kind === 'entity') return refersTo.entity;
  if (refersTo?.kind !== 'property') return undefined;
  const type = service.entities.find((e) => e.name === refersTo.entity)?.properties.find((p) => p.name === refersTo.property)?.type;
  return type?.kind === 'link' ? type.entity : undefined;
}

function allowedIn(service: ServiceDescription, operation: OperationDescription, entity: string): ActsOn['allowedIn'] {
  // Where the transition has happened already, it can still create the record.
  const alsoAfter = operation.idempotent && operation.creates.length > 0;
  const lifecycles = service.entities.find((e) => e.name === entity)?.lifecycles ?? [];
  return lifecycles.flatMap((lifecycle) => {
    const performed = new Set(operation.performs.filter((t) => t.entity === entity && t.lifecycle === lifecycle.name).map((t) => t.transition));
    if (performed.size === 0) return [];
    const allowed = new Set(lifecycle.transitions.filter((t) => performed.has(t.name)).flatMap((t) => (alsoAfter ? [...t.from, t.to] : t.from)));
    return [{ lifecycle: lifecycle.name, states: lifecycle.states.map((s) => s.name).filter((name) => allowed.has(name)) }];
  });
}

/** Whether every value but those named may be left out. */
export const needsNothingBut = (values: readonly Taken['value'][], ...names: readonly string[]): boolean =>
  !values.some((value) => !names.includes(value.name) && isNonNullType(value.type) && value.defaultValue === undefined);

/** Whether the person has to give nothing but the value at `idPath`. */
export function needsOnlyTheId(field: GraphQLField<unknown, unknown>, idPath: IdPath): boolean {
  let values: readonly Taken['value'][] = field.args;
  for (const name of idPath) {
    if (!needsNothingBut(values, name)) return false;
    const type = getNamedType(values.find((value) => value.name === name)!.type);
    values = isInputObjectType(type) ? Object.values(type.getFields()) : [];
  }
  return true;
}
