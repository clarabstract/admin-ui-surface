// The rules of the description that the room service can't tell apart. Each
// operation has a role of its own, so that a caller is told of it alone.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeService } from 'graphql-command-runner';
import { describer } from '../../src/describe-for-caller.ts';
import { prepareOperations } from '../../src/operations.ts';
import { referencesOf } from '../../src/references.ts';
import { callerWith } from '../support/service.ts';

const stage = `
lifecycles:
  stage:
    starts: states.open
    states: { open: not done, done: done }
    transitions:
      finish: { from: [states.open], to: states.done }
      lapse: { from: [states.open], to: states.done, after: a year }
    final: [states.done]`;
const TASK = `entity: task
description: A task.
label: "{properties.title}"
properties:
  title: { type: short-text, required: true }
  stage: { type: lifecycles.stage }${stage}`;
const OWNER = `entity: owner
description: An owner.
label: "{properties.name}"
properties:
  name: { type: short-text, required: true }
  stage: { type: lifecycles.stage }${stage}`;

const operations: Record<string, [kind: 'query' | 'mutation', text: string]> = {
  FINISH: ['mutation', 'finish(id: ID!): Payload! @effect(kind: DESTRUCTIVE) @spec(performs: ["entities.task.lifecycles.stage.transitions.finish"])'],
  DROP: ['mutation', 'drop(id: ID!): Payload! @effect(kind: DESTRUCTIVE) @spec(removes: ["entities.task"])'],
  DROP_LISTED: ['mutation', 'dropListed(refs: [Ref!]!): Payload! @effect(kind: DESTRUCTIVE) @spec(removes: ["entities.task"])'],
  DROP_MAYBE: ['mutation', 'dropMaybe(id: ID): Payload! @effect(kind: DESTRUCTIVE) @spec(removes: ["entities.task"])'],
  DROP_MANY: ['mutation', 'dropMany(id: [ID!]!): Payload! @effect(kind: DESTRUCTIVE) @spec(removes: ["entities.task"])'],
  DROP_TITLED: ['mutation', 'dropTitled(title: ID! @spec(path: "entities.task.properties.title")): Payload! @effect(kind: DESTRUCTIVE) @spec(removes: ["entities.task"])'],
  COUNT: ['query', 'count(stage: String @spec(path: "entities.task.properties.stage")): Int'],
  EXPLAIN: ['query', 'explain(how: String @spec(path: "entities.task.lifecycles.stage.transitions.lapse")): String'],
  OWNER_STAGE: ['query', 'ownerStage(stage: String @spec(path: "entities.owner.lifecycles.stage")): String'],
  BRIEF: ['query', 'brief(id: ID!): Brief'],
  WITHOUT_ID: ['query', 'withoutId(id: ID!): WithoutId'],
  TASK: ['query', 'task(id: ID!): Task'],
  OWNER: ['query', 'owner(id: ID!): Owner'],
  PAY: ['query', 'pay(amount: Decimal!, after: Cursor!, code: Code!): Int'],
};
const fields = (kind: string) =>
  Object.entries(operations)
    .filter(([, [k]]) => k === kind)
    .map(([role, [, text]]) => `  ${text} @allow(roles: [${role}])`)
    .join('\n');
const service = describeService({
  name: 'tasks',
  schema: `
enum Role { ${Object.keys(operations).join(' ')} }
scalar Code
input Ref { id: ID! }
type Brief @spec(path: "entities.task") { id: ID! }
type WithoutId @spec(path: "entities.task") { title: String! }
type Task @spec(path: "entities.task") { id: ID! title: String! }
type Owner @spec(path: "entities.owner") { id: ID! name: String! }
type Payload @spec(path: "value-types.payload") { done: Boolean errors: [Refusal!]! }
union Refusal = NotFound
type Query {\n${fields('query')}\n}
type Mutation {\n${fields('mutation')}\n}`,
  entitySpecs: [TASK, OWNER],
});
const references = referencesOf(service);
const describeFor = describer(service, prepareOperations(service, references).operations, references);
const forRoles = (...roles: string[]) => describeFor(callerWith(roles, ['tasks:read', 'tasks:write']));
const names = (list: readonly { name: string }[] | undefined) => list?.map((x) => x.name);

describe('the record acted on', () => {
  it('counts what the operation removes', () => {
    const [drop] = forRoles('DROP').operations;
    assert.deepEqual([drop!.actsOn, drop!.effect], [{ entity: 'task', idPath: ['id'], allowedIn: [] }, 'DESTRUCTIVE']);
  });
  it('is known only from one ID! outside any list that refers to the entity itself, or to nothing', () => {
    for (const role of ['DROP_LISTED', 'DROP_MAYBE', 'DROP_MANY', 'DROP_TITLED']) assert.equal(forRoles(role).operations[0]!.actsOn, null, role);
  });
});

describe('an entity', () => {
  it('is listed for an actsOn alone, with the lifecycle an allowedIn names and the property that holds it', () => {
    const { entities } = forRoles('FINISH');
    assert.deepEqual(names(entities), ['task']);
    assert.deepEqual(names(entities[0]!.properties), ['title', 'stage']);
    assert.deepEqual(names(entities[0]!.lifecycles), ['stage']);
    assert.deepEqual(names(entities[0]!.lifecycles[0]!.transitions), ['finish']);
  });
  it('has the lifecycle of a property that an argument refers to', () => {
    const { operations: [count], entities } = forRoles('COUNT');
    assert.deepEqual(count!.arguments[0]!.refersTo, { kind: 'property', entity: 'task', property: 'stage' });
    assert.deepEqual([names(entities[0]!.lifecycles), names(entities[0]!.lifecycles[0]!.transitions)], [['stage'], []]);
  });
  it('has a transition that something refers to, even one that happens on its own', () => {
    assert.deepEqual(names(forRoles('EXPLAIN').entities[0]!.lifecycles[0]!.transitions), ['lapse']);
  });
  it('has no transition for another entity’s of the same name', () => {
    const owner = forRoles('FINISH', 'OWNER_STAGE').entities.find((e) => e.name === 'owner')!;
    assert.deepEqual(owner.lifecycles[0]!.transitions, []);
  });
  it('is found only by a query that returns its ID and all its label needs', () => {
    assert.equal(forRoles('BRIEF', 'WITHOUT_ID').entities[0]!.findById, null);
    assert.deepEqual(forRoles('BRIEF', 'WITHOUT_ID', 'TASK').entities[0]!.findById, { operation: 'task', idPath: ['id'] });
  });
});

it('describes a Decimal by its pattern, and a Cursor and a scalar of the service’s own as any string', () => {
  const { properties } = forRoles('PAY').operations[0]!.argumentsSchema as { properties: unknown };
  assert.deepEqual(properties, { amount: { type: 'string', pattern: '^[+-]?[0-9]+(\\.[0-9]+)?$' }, after: { type: 'string' }, code: { type: 'string' } });
});
