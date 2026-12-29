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
  owner: { type: entities.owner }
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
  // Two of one entity: neither, one, and one among several named id.
  MERGE: ['mutation', 'merge(from: ID! @spec(path: "entities.task"), to: ID! @spec(path: "entities.task")): Payload! @effect(kind: DESTRUCTIVE) @spec(removes: ["entities.task"])'],
  MERGE_INTO: ['mutation', 'mergeInto(id: ID! @spec(path: "entities.task"), into: ID! @spec(path: "entities.task")): Payload! @effect(kind: DESTRUCTIVE) @spec(removes: ["entities.task"])'],
  MERGE_BARE: ['mutation', 'mergeBare(id: ID!, into: ID! @spec(path: "entities.task")): Payload! @effect(kind: DESTRUCTIVE) @spec(removes: ["entities.task"])'],
  DROP_TWICE: ['mutation', 'dropTwice(id: ID!, ref: Ref!): Payload! @effect(kind: DESTRUCTIVE) @spec(removes: ["entities.task"])'],
  GIVE: ['query', 'give(tasks: [TaskRef!]!, owners: [ID!] @spec(path: "entities.owner"), to: ID @spec(path: "entities.task.properties.owner"), title: String @spec(path: "entities.task")): Int'],
  EDIT_MANY: ['mutation', 'editMany(ids: [ID!]! @spec(path: "entities.task"), title: String! @spec(path: "entities.task.properties.title")): Payload! @effect(kind: WRITE) @spec(changes: ["entities.task.properties.title"])'],
  LIST_OF: ['query', 'listOf(first: Int, after: Cursor, owner: ID!): Tasks!'],
  LIST_OF_OTHER: ['query', 'listOfOther(first: Int, after: Cursor, title: String!): Tasks!'],
  LIST_ALL: ['query', 'listAll(first: Int! = 5, after: Cursor, title: String, open: Boolean! = true): Tasks!'],
  LIST_NEEDY: ['query', 'listNeedy(first: Int!, after: Cursor): Tasks!'],
  LIST_MIDDLE: ['query', 'listMiddle(first: Int, after: Cursor!): Tasks!'],
  LIST_NO_FIRST: ['query', 'listNoFirst(after: Cursor): Tasks!'],
  LIST_NO_AFTER: ['query', 'listNoAfter(first: Int): Tasks!'],
  LIST_TEXT_AFTER: ['query', 'listTextAfter(first: Int, after: String): Tasks!'],
  LIST_BRIEF: ['query', 'listBrief(first: Int, after: Cursor): Briefs!'],
  LIST_NO_NEXT: ['query', 'listNoNext(first: Int, after: Cursor): Unpaged!'],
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
input TaskRef { id: ID! @spec(path: "entities.task") }
type Tasks @spec(path: "value-types.tasks") { items: [Task!]! next: Cursor }
type Briefs @spec(path: "value-types.briefs") { items: [Brief!]! next: Cursor }
type Unpaged @spec(path: "value-types.unpaged") { items: [Task!]! next: String }
type Brief @spec(path: "entities.task") { id: ID! version: Int! }
type WithoutId @spec(path: "entities.task") { title: String! version: Int! }
type Task @spec(path: "entities.task") { id: ID! title: String! version: Int! }
type Owner @spec(path: "entities.owner") { id: ID! name: String! }
type Payload @spec(path: "value-types.payload") { done: Boolean errors: [Refusal!]! }
union Refusal = NotFound
type Query {\n${fields('query')}\n}
type Mutation {\n${fields('mutation')}\n}`,
  entitySpecs: [TASK, OWNER],
});
const references = referencesOf(service);
const describeFor = describer(service, prepareOperations(service, references).operations, references);
const forRoles = (...roles: string[]) => describeFor(callerWith(roles, ['tasks:read', 'tasks:write', 'tasks:admin']));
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

describe('two values that could be the record acted on', () => {
  const [actsOn, recordIds] = [(role: string) => forRoles(role).operations[0]!.actsOn?.idPath, (role: string) => forRoles(role).operations[0]!.recordIds.map((r) => r.path)];
  it('leave it unknown, and both are offered', () => {
    for (const [role, paths] of [['MERGE', [['from'], ['to']]], ['MERGE_BARE', [['id'], ['into']]], ['DROP_TWICE', [['id'], ['ref', 'id']]]] as const) {
      assert.deepEqual([actsOn(role), recordIds(role)], [undefined, paths], role);
    }
  });
  it('are told apart by the only one named id, when both refer to the entity', () => {
    assert.deepEqual([actsOn('MERGE_INTO'), recordIds('MERGE_INTO')], [['id'], [['id'], ['into']]]);
  });
});

it('finds every value that takes a record’s ID, through lists and links, and no value of another type', () => {
  assert.deepEqual(forRoles('GIVE').operations[0]!.recordIds, [
    { entity: 'task', path: ['tasks', 'id'], inList: true },
    { entity: 'owner', path: ['owners'], inList: true },
    { entity: 'owner', path: ['to'], inList: false },
  ]);
  assert.deepEqual(names(forRoles('GIVE').entities), ['task', 'owner']);
  // Not the ID that goes with each version an edit was based on.
  const [edit] = forRoles('EDIT_MANY').operations;
  assert.deepEqual([names(edit!.arguments), edit!.recordIds], [['ids', 'title', 'expectedVersion', 'idempotencyKey'], [{ entity: 'task', path: ['ids'], inList: true }]]);
});

describe('the query that lists an entity’s records', () => {
  const lister = (...roles: string[]) => forRoles(...roles).entities.find((e) => e.name === 'task')?.listRecords;
  it('is the first that needs no value, or else the first', () => {
    assert.deepEqual(lister('LIST_OF', 'LIST_OF_OTHER', 'LIST_ALL', 'LIST_NEEDY'), { operation: 'listAll' });
    assert.deepEqual(lister('LIST_OF', 'LIST_OF_OTHER'), { operation: 'listOf' });
    // The page gives `first` itself.
    assert.deepEqual(lister('LIST_OF', 'LIST_NEEDY'), { operation: 'listNeedy' });
  });
  it('is none that can’t be paged or doesn’t give the label', () => {
    for (const role of ['LIST_NO_FIRST', 'LIST_NO_AFTER', 'LIST_MIDDLE', 'LIST_TEXT_AFTER', 'LIST_BRIEF', 'LIST_NO_NEXT']) assert.equal(lister(role), null, role);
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
