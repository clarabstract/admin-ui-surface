// What each part of the schema refers to in the entity specs, by name.
import type { OperationDescription, ServiceDescription, SpecItem } from 'graphql-command-runner';

/** Each gives null for anything that refers to nothing, such as whatever the framework declares. */
export interface References {
  ofType(type: string): SpecItem | null;
  /** A type's field, or an enum's value. */
  ofMember(type: string, member: string): SpecItem | null;
  ofArgument(operation: OperationDescription, argument: string): SpecItem | null;
}

export function referencesOf(service: ServiceDescription): References {
  const types = new Map(service.types.map((type) => [type.name, { refersTo: type.refersTo, members: new Map(type.members.map((m) => [m.name, m.refersTo])) }]));
  return {
    ofType: (type) => types.get(type)?.refersTo ?? null,
    ofMember: (type, member) => types.get(type)?.members.get(member) ?? null,
    ofArgument: (operation, argument) => operation.arguments.find((a) => a.name === argument)?.refersTo ?? null,
  };
}
