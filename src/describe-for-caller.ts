// The description one caller is given: the operations they may run, and of the
// rest only what those need.
import { isEnumType, isInputObjectType, isObjectType, isScalarType, isSpecifiedScalarType, type GraphQLNamedType } from 'graphql';
import type { EntityDescription, ServiceDescription, SpecItem } from 'graphql-command-runner';
import type { Authenticated, Caller } from 'jwt-tenant-auth';
import { inputFields, type PreparedOperation } from './operations.ts';
import type { References } from './references.ts';
import type { AdminDescription, AdminEntity, AdminOperation, AdminType } from './types.ts';

/** Gives what describes the service to one caller. Nothing is kept between calls. */
export function describer(service: ServiceDescription, prepared: readonly PreparedOperation[], references: References): (authenticated: Authenticated) => AdminDescription {
  const describeType = typeDescriber(service, prepared, references);
  return ({ caller, tenants, tenantNames }) => {
    const roles = countedRoles(service, caller);
    const listed = prepared.filter(({ source }) => caller.scopes.includes(source.scope) && source.roles.some((role) => roles.has(role)));
    const types = typesOf(listed, describeType);
    return {
      name: service.name,
      description: service.description,
      tenantId: caller.tenantId,
      tenants,
      ...(tenantNames === undefined ? {} : { tenantNames }),
      operations: listed.map((operation) => operation.listed),
      types,
      entities: entitiesOf(service, listed, types),
    };
  };
}

/**
 * The caller's roles that count, as the runner's `countedRoles` works them
 * out: the runner itself isn't given to this package, only what it says of
 * the service. Without the admin scope only the roles marked for chat count.
 */
function countedRoles({ roles, scopes }: ServiceDescription, caller: Caller): ReadonlySet<string> {
  const all = caller.scopes.includes(scopes.admin);
  return new Set(roles.filter(({ name, chat }) => (all || chat) && caller.roles.includes(name)).map(({ name }) => name));
}

/** Describes a type by name, an object with only the fields given. Gives undefined for a built-in scalar. */
type DescribeType = (name: string, returned?: ReadonlySet<string>) => AdminType | undefined;

function typeDescriber({ schema }: ServiceDescription, prepared: readonly PreparedOperation[], references: References): DescribeType {
  const describe = (type: GraphQLNamedType): AdminType | undefined => {
    const { name } = type;
    const about = { name, description: type.description ?? null };
    if (isScalarType(type)) return isSpecifiedScalarType(type) ? undefined : { ...about, kind: 'scalar' };
    const refersTo = references.ofType(name);
    const member = (m: { readonly name: string; readonly description?: string | null | undefined }) => ({ name: m.name, description: m.description ?? null, refersTo: references.ofMember(name, m.name) });
    if (isEnumType(type)) return { ...about, kind: 'enum', refersTo, values: type.getValues().map(member) };
    if (isInputObjectType(type)) return { ...about, kind: 'input', refersTo, fields: inputFields(schema, type, references) };
    if (isObjectType(type)) return { ...about, kind: 'object', refersTo, fields: Object.values(type.getFields()).map((field) => ({ ...member(field), type: String(field.type) })) };
    throw new TypeError('an operation returns a type that is neither an object, an enum nor a scalar');
  };
  // Each type whole, once.
  const names = new Set(prepared.flatMap((operation) => [...operation.returned.keys(), ...operation.otherTypes]));
  const whole = new Map([...names].map((name) => [name, describe(schema.getType(name)!)]));
  return (name, returned) => {
    const type = whole.get(name);
    return type?.kind === 'object' ? { ...type, fields: type.fields.filter((field) => returned?.has(field.name)) } : type;
  };
}

/** In the order of their code units, which no locale changes. */
const byName = (a: { readonly name: string }, b: { readonly name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

function typesOf(listed: readonly PreparedOperation[], describeType: DescribeType): AdminType[] {
  // An object type one operation returns in full and another only as a link has the fields of both.
  const returned = new Map<string, Set<string>>();
  for (const operation of listed) {
    for (const [type, fields] of operation.returned) returned.set(type, new Set([...(returned.get(type) ?? []), ...fields]));
  }
  const names = new Set([...returned.keys(), ...listed.flatMap((operation) => [...operation.otherTypes])]);
  return [...names]
    .map((name) => describeType(name, returned.get(name)))
    .filter((type) => type !== undefined)
    .sort(byName);
}

/** Every `refersTo` in the operations and types listed. */
function* itemsReferredTo(operations: readonly AdminOperation[], types: readonly AdminType[]): Generator<SpecItem> {
  const holders = [
    ...operations.flatMap((operation) => operation.arguments),
    ...types.flatMap((type) => (type.kind === 'scalar' ? [] : [type, ...(type.kind === 'enum' ? type.values : type.fields)])),
  ];
  for (const { refersTo } of holders) if (refersTo) yield refersTo;
}

function entitiesOf(service: ServiceDescription, listed: readonly PreparedOperation[], types: readonly AdminType[]): AdminEntity[] {
  const operations = listed.map((operation) => operation.listed);
  const items = [...itemsReferredTo(operations, types)];
  const byKey = new Map(service.entities.map((entity) => [entity.name, entity]));
  // A set takes in what is added while it is gone through, so the labels are followed all the way.
  const named = new Set([...items.map((item) => item.entity), ...operations.flatMap(({ actsOn, recordIds }) => [...(actsOn ? [actsOn.entity] : []), ...recordIds.map((id) => id.entity)])]);
  for (const name of named) {
    for (const part of byKey.get(name)?.label.parts ?? []) if (part.kind === 'property' && part.link !== null) named.add(part.link);
  }
  return service.entities.filter((entity) => named.has(entity.name)).map((entity) => describeEntity(entity, listed, items.filter((item) => item.entity === entity.name)));
}

/** One listed entity, with only what `items`, the listed operations and its label need. */
function describeEntity(entity: EntityDescription, listed: readonly PreparedOperation[], items: readonly SpecItem[]): AdminEntity {
  const properties = new Set<string>(entity.label.parts.flatMap((part) => (part.kind === 'property' ? [part.property] : [])));
  const lifecycles = new Set<string>();
  const transitionsNamed = new Set<string>();
  const key = (lifecycle: string, transition: string) => `${lifecycle}.${transition}`;
  for (const item of items) {
    if ('property' in item) properties.add(item.property);
    if ('lifecycle' in item) lifecycles.add(item.lifecycle);
    if (item.kind === 'transition') transitionsNamed.add(key(item.lifecycle, item.transition));
  }
  for (const { listed: { actsOn } } of listed) {
    if (actsOn?.entity === entity.name) for (const { lifecycle } of actsOn.allowedIn) lifecycles.add(lifecycle);
  }
  // A listed property brings its lifecycle, and then a listed lifecycle every property that holds it.
  for (const { name, type } of entity.properties) if (type.kind === 'lifecycle' && properties.has(name)) lifecycles.add(type.lifecycle);
  for (const { name, type } of entity.properties) if (type.kind === 'lifecycle' && lifecycles.has(type.lifecycle)) properties.add(name);

  const performed = new Set(listed.flatMap(({ source }) => source.performs.filter((t) => t.entity === entity.name).map((t) => key(t.lifecycle, t.transition))));
  const finder = listed.find((operation) => operation.findsLabel && operation.listed.actsOn?.entity === entity.name)?.listed;
  // One that needs no value, or else one the person gives its values first.
  const lists = listed.filter((operation) => operation.lists?.entity === entity.name);
  const lister = (lists.find((operation) => !operation.lists!.needsValue) ?? lists[0])?.listed;
  return {
    name: entity.name,
    description: entity.description,
    label: entity.label,
    properties: entity.properties.filter((property) => properties.has(property.name)),
    lifecycles: entity.lifecycles
      .filter((lifecycle) => lifecycles.has(lifecycle.name))
      .map((lifecycle) => ({
        ...lifecycle,
        transitions: lifecycle.transitions.filter((t) => transitionsNamed.has(key(lifecycle.name, t.name)) || (t.after === null && performed.has(key(lifecycle.name, t.name)))),
      })),
    findById: finder?.actsOn ? { operation: finder.name, idPath: finder.actsOn.idPath } : null,
    listRecords: lister ? { operation: lister.name } : null,
  };
}
