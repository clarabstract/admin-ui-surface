// Which record an operation acts on, and where in its arguments that record's
// ID goes. `AdminOperation.actsOn` has the rules.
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

/** Every argument, and every field below one at any depth, outside any list. Only for input types that don't hold themselves. */
function* valuesTaken(operation: OperationDescription, field: GraphQLField<unknown, unknown>, references: References): Generator<Taken> {
  const below = function* (taken: Taken): Generator<Taken> {
    yield taken;
    const type = getNullableType(taken.value.type);
    if (isListType(type) || !isInputObjectType(type)) return;
    for (const inner of Object.values(type.getFields())) {
      yield* below({ path: [...taken.path, inner.name], value: inner, refersTo: references.ofMember(type.name, inner.name) });
    }
  };
  for (const value of field.args) yield* below({ path: [value.name], value, refersTo: references.ofArgument(operation, value.name) });
}

export function actsOn(service: ServiceDescription, operation: OperationDescription, field: GraphQLField<unknown, unknown>, references: References): AdminOperation['actsOn'] {
  const entity = entityActedOn(operation, field, references);
  if (entity === undefined) return null;
  const ids = [...valuesTaken(operation, field, references)].filter(({ value }) => String(value.type) === 'ID!');
  const said = ids.filter(({ refersTo }) => refersTo?.kind === 'entity' && refersTo.entity === entity);
  const candidates = said.length > 0 ? said : ids.filter(({ value }) => value.name === 'id' && !hasSpecPath(service.schema, value));
  if (candidates.length !== 1) return null;
  return { entity, idPath: candidates[0]!.path, allowedIn: allowedIn(service, operation, entity) };
}

function allowedIn(service: ServiceDescription, operation: OperationDescription, entity: string): ActsOn['allowedIn'] {
  const lifecycles = service.entities.find((e) => e.name === entity)?.lifecycles ?? [];
  return lifecycles.flatMap((lifecycle) => {
    const performed = new Set(operation.performs.filter((t) => t.entity === entity && t.lifecycle === lifecycle.name).map((t) => t.transition));
    if (performed.size === 0) return [];
    const from = new Set(lifecycle.transitions.filter((t) => performed.has(t.name)).flatMap((t) => t.from));
    return [{ lifecycle: lifecycle.name, states: lifecycle.states.map((s) => s.name).filter((name) => from.has(name)) }];
  });
}

/** Whether the person has to give nothing but the value at `idPath`. */
export function needsOnlyTheId(field: GraphQLField<unknown, unknown>, idPath: IdPath): boolean {
  let values: readonly (GraphQLArgument | GraphQLInputField)[] = field.args;
  for (const name of idPath) {
    if (values.some((value) => value.name !== name && isNonNullType(value.type) && value.defaultValue === undefined)) return false;
    const type = getNamedType(values.find((value) => value.name === name)!.type);
    values = isInputObjectType(type) ? Object.values(type.getFields()) : [];
  }
  return true;
}
