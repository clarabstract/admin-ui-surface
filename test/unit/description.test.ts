import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { AdminDescription, AdminType } from '../../src/index.ts';
import { describer } from '../../src/describe-for-caller.ts';
import { prepareOperations } from '../../src/operations.ts';
import { referencesOf } from '../../src/references.ts';
import { TENANTS, callerWith, service } from '../support/service.ts';

const references = referencesOf(service);
const describeFor = describer(service, prepareOperations(service, references).operations, references);
/** As it arrives: through JSON. */
const forCaller = (roles: string[], scopes?: string[]): AdminDescription => JSON.parse(JSON.stringify(describeFor(callerWith(roles, scopes))));
const operation = (d: AdminDescription, name: string) => d.operations.find((o) => o.name === name)!;
const type = <K extends AdminType['kind']>(d: AdminDescription, name: string, _kind: K) => d.types.find((t) => t.name === name) as Extract<AdminType, { kind: K }>;
const entity = (d: AdminDescription, name: string) => d.entities.find((e) => e.name === name)!;
const names = (list: readonly { name: string }[]) => list.map((x) => x.name);

const ALL = ['rooms:read', 'rooms:write', 'rooms:admin'];
const member = forCaller(['MEMBER']);
const admin = forCaller(['ADMIN']);

describe('what a caller is told of', () => {
  it('is the operations their roles and scopes allow, in schema order', () => {
    assert.deepEqual(names(member.operations), ['roomNamed', 'roomAt', 'room', 'roomAgain', 'bookings', 'booking', 'bookingOfRoom', 'bookingOfOther', 'confirm', 'book']);
    assert.deepEqual(names(admin.operations), ['room', 'site', 'confirmWithRoom', 'confirmOnceWithRoom', 'confirmAgain', 'repaint', 'move', 'merge', 'removeMany']);
    assert.deepEqual(names(forCaller(['ADMIN'], ['rooms:write', 'rooms:admin']).operations), ['confirmWithRoom', 'confirmOnceWithRoom', 'confirmAgain', 'repaint', 'move', 'merge', 'removeMany']);
    assert.deepEqual(names(forCaller(['ADMIN'], ['rooms:read', 'rooms:admin']).operations), ['room', 'site']);
  });
  it('counts, without the admin scope, only the roles marked for chat', () => {
    const chat = ['rooms:read', 'rooms:write'];
    assert.deepEqual(names(forCaller(['MEMBER', 'ADMIN'], chat).operations), names(member.operations));
    assert.deepEqual(forCaller(['ADMIN'], chat).operations, []);
    // The scope lets listed roles count and adds none.
    assert.deepEqual(forCaller([], ALL).operations, []);
    assert.deepEqual(forCaller(['admin', 'OWNER'], ALL).operations, []);
  });
  it('is their tenants, with the names the token gives and no names when it gives none', () => {
    const tenantNames = { [TENANTS[1]]: '<b>Home</b>' };
    assert.deepEqual(describeFor({ ...callerWith([]), tenantNames }).tenantNames, tenantNames);
    assert.ok(!('tenantNames' in describeFor(callerWith([]))));
  });
  it('is nothing for someone who may run nothing', () => {
    for (const d of [forCaller([]), forCaller(['MEMBER'], []), forCaller(['NOBODY'], ['other:read'])]) {
      assert.deepEqual([d.operations, d.types, d.entities], [[], [], []]);
      assert.deepEqual([d.name, d.description, d.tenantId, d.tenants], ['rooms', 'Rooms, and who has them when.', TENANTS[0], [...TENANTS]]);
    }
  });
});

describe('an operation', () => {
  it('has its arguments, defaults and texts as the schema has them', () => {
    const room = operation(member, 'room');
    assert.deepEqual(room.arguments, [
      { name: 'id', type: 'ID!', description: null, refersTo: null },
      { name: 'code', type: 'DoorCode', description: null, refersTo: null },
      { name: 'limit', type: 'Int!', description: null, default: 3, refersTo: null },
    ]);
    assert.equal(room.returns, 'Room');
    assert.equal(room.effect, null);
    assert.deepEqual([room.idempotent, operation(member, 'confirm').idempotent, operation(member, 'book').idempotent], [false, true, false]);
    assert.equal(room.document, service.operations.find((o) => o.name === 'room')!.responseDocument);
    assert.deepEqual(names(operation(member, 'book').arguments), ['roomId', 'id', 'slot', 'idempotencyKey']);
    assert.deepEqual(names(operation(member, 'confirm').arguments), ['id']);
    assert.deepEqual(names(operation(admin, 'repaint').arguments), ['target', 'kind', 'expectedVersion', 'idempotencyKey']);
    assert.equal(operation(member, 'roomAt').description, 'One with more to give than an ID.');
  });
  it('names the argument for the version of an edit, and none for anything else', () => {
    assert.equal(operation(admin, 'repaint').versionArgument, 'expectedVersion');
    for (const name of ['room', 'book', 'confirm']) assert.equal(operation(member, name).versionArgument, null, name);
  });
  it('lists each aliased field with its type', () => {
    assert.deepEqual(operation(member, 'confirm').aliases, [{ type: 'Shut', field: 'by', responseKey: 'Shut_by' }]);
    assert.deepEqual(operation(member, 'room').aliases, []);
  });
  it('has a JSON Schema of its arguments with the wire forms', () => {
    const ajv = new Ajv2020({ strict: false, validateFormats: false });
    const room = ajv.compile(operation(member, 'room').argumentsSchema);
    assert.ok(room({ id: TENANTS[0].toUpperCase(), code: 'anything' }));
    assert.ok(!room({ id: '8'.repeat(26) }) && !room({ id: 'x' }) && !room({}) && !room({ id: TENANTS[0], other: 1 }));
    const slot = (operation(member, 'book').argumentsSchema as any).properties.slot;
    assert.equal(slot.properties.from.format, 'date-time');
    assert.equal(slot.properties.day.anyOf[0].format, 'date');
  });
});

describe('the record an operation acts on', () => {
  const actsOn = (d: AdminDescription, name: string) => operation(d, name).actsOn;
  it('is the entity a query returns directly, found by an id or by what refers to it', () => {
    assert.deepEqual(actsOn(member, 'room'), { entity: 'room', idPath: ['id'], allowedIn: [] });
    assert.deepEqual(actsOn(member, 'booking'), { entity: 'booking', idPath: ['ref', 'id'], allowedIn: [] });
  });
  it('is not guessed when there is no ID, the id has any path, or the query returns a page', () => {
    for (const name of ['roomNamed', 'bookingOfRoom', 'bookingOfOther', 'bookings']) assert.equal(actsOn(member, name), null, name);
  });
  it('is null for a mutation that creates it, names two entities, or takes its ID twice or in a list', () => {
    assert.equal(actsOn(member, 'book'), null);
    for (const name of ['move', 'merge', 'removeMany']) assert.equal(actsOn(admin, name), null, name);
  });
  it('is found by what refers to the entity, below an argument too', () => {
    assert.deepEqual(actsOn(admin, 'repaint'), { entity: 'room', idPath: ['target', 'room'], allowedIn: [] });
  });
  it('gives the states its transitions leave from, in the lifecycle’s order', () => {
    assert.deepEqual(actsOn(member, 'confirm'), { entity: 'booking', idPath: ['id'], allowedIn: [{ lifecycle: 'status', states: ['requested', 'confirmed'] }] });
  });
  it('gives the states they lead to as well, only when it is idempotent and creates a record too', () => {
    const states = (name: string) => actsOn(admin, name)!.allowedIn;
    assert.deepEqual(states('confirmWithRoom'), [{ lifecycle: 'status', states: ['requested', 'confirmed'] }]);
    for (const name of ['confirmOnceWithRoom', 'confirmAgain']) assert.deepEqual(states(name), [{ lifecycle: 'status', states: ['requested'] }], name);
  });
});

describe('the values that take a record’s ID', () => {
  const recordIds = (d: AdminDescription, name: string) => operation(d, name).recordIds.map(({ entity: of, path, inList }) => `${of} ${path.join('.')}${inList ? ' in a list' : ''}`);
  it('are where actsOn puts it, what refers to an entity, and what refers to a link', () => {
    assert.deepEqual(recordIds(member, 'booking'), ['booking ref.id']);
    assert.deepEqual(recordIds(admin, 'merge'), ['room from', 'room to']);
    assert.deepEqual(recordIds(member, 'bookingOfRoom'), ['room id']);
    assert.deepEqual(recordIds(member, 'book'), ['room roomId']);
  });
  it('are none where nothing says whose ID it is', () => {
    for (const [d, name] of [[member, 'bookingOfOther'], [member, 'bookings'], [admin, 'move'], [admin, 'removeMany']] as const) assert.deepEqual(recordIds(d, name), [], name);
  });
});

describe('the types', () => {
  it('are those the listed operations need, by name, without built-in scalars or the errors’ union', () => {
    assert.deepEqual(names(member.types), ['Booking', 'BookingPayload', 'BookingRef', 'BookingStatus', 'ByRoom', 'Cursor', 'Date', 'DateTime', 'Decimal', 'DoorCode', 'Money', 'NotFound', 'Page', 'Room', 'RoomKind', 'Shut', 'Site', 'Slot', 'Taken']);
    assert.deepEqual(names(forCaller(['GUEST']).types), []);
  });
  it('have only id when reached as a link, and every field when something returns them', () => {
    assert.deepEqual(type(member, 'Site', 'object').fields, [{ name: 'id', type: 'ID!', description: null, refersTo: null }]);
    assert.deepEqual(names(type(admin, 'Site', 'object').fields), ['id', 'name']);
    assert.deepEqual(names(type(member, 'Room', 'object').fields), ['id', 'name', 'kind', 'site', 'code', 'version']);
    assert.deepEqual(names(type(forCaller(['CLEANER']), 'Room', 'object').fields), ['id']);
  });
  it('give a default as it is sent, and tell a default of null from none', () => {
    const fields = Object.fromEntries(type(member, 'Slot', 'input').fields.map((f) => [f.name, f]));
    assert.deepEqual([fields['nights']!.default, fields['tags']!.default, fields['kind']!.default, fields['note']!.default], [2, ['a', 'b'], 'HALL', null]);
    assert.ok(!('default' in fields['from']!));
    assert.deepEqual(names(type(member, 'ByRoom', 'input').fields), ['id', 'name']);
  });
  it('say what they refer to, null for the framework’s', () => {
    assert.deepEqual(type(member, 'BookingStatus', 'enum').values[0], { name: 'REQUESTED', description: 'Asked for.', refersTo: { kind: 'state', entity: 'booking', lifecycle: 'status', state: 'requested' } });
    assert.equal(type(member, 'NotFound', 'object').refersTo, null);
    assert.deepEqual(type(member, 'DoorCode', 'scalar'), { name: 'DoorCode', description: 'A door code.', kind: 'scalar' });
  });
});

describe('the entities', () => {
  it('are those named, and those a listed label links to, in the service’s order', () => {
    assert.deepEqual(names(member.entities), ['booking', 'room', 'site']);
    // Only as links and labels.
    assert.deepEqual(names(forCaller(['CLEANER']).entities), ['booking', 'room', 'site']);
  });
  it('have the label unchanged, its sensitivity counted through the link', () => {
    assert.deepEqual(entity(member, 'room').label, service.entities.find((e) => e.name === 'room')!.label);
    assert.equal(entity(member, 'room').label.sensitivity, 'confidential');
  });
  it('have only the properties and lifecycles that are named', () => {
    assert.deepEqual(names(entity(member, 'booking').properties), ['title', 'room', 'also-in', 'status', 'price']);
    assert.deepEqual(names(entity(member, 'booking').lifecycles), ['status']);
    // Reached only as a link: what its label needs.
    assert.deepEqual(names(entity(forCaller(['CLEANER']), 'room').properties), ['name', 'site']);
  });
  it('have only the transitions a listed operation performs, and none that happens on its own', () => {
    assert.deepEqual(names(entity(member, 'booking').lifecycles[0]!.transitions), ['reopen', 'confirm']);
    assert.deepEqual(names(entity(member, 'booking').lifecycles[0]!.states), ['requested', 'confirmed', 'over']);
    assert.deepEqual(entity(forCaller(['CLEANER']), 'booking').lifecycles[0]!.transitions, []);
  });
  it('are listed by a query that pages through them', () => {
    assert.deepEqual(entity(member, 'booking').listRecords, { operation: 'bookings' });
    assert.equal(entity(member, 'room').listRecords, null);
    assert.equal(entity(forCaller(['CLEANER']), 'booking').listRecords, null);
  });
  it('are found by the first listed query that needs only the ID, and by none the caller may not run', () => {
    assert.deepEqual(entity(member, 'room').findById, { operation: 'room', idPath: ['id'] });
    assert.deepEqual(entity(member, 'booking').findById, { operation: 'booking', idPath: ['ref', 'id'] });
    assert.equal(entity(member, 'site').findById, null);
    assert.deepEqual(entity(admin, 'site').findById, { operation: 'site', idPath: ['id'] });
    assert.ok(!names(member.operations).includes('site'));
  });
});
