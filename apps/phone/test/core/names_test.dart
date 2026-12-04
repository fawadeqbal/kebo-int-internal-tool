import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:rfq_desk/core/api.dart';
import 'package:rfq_desk/core/keep.dart';
import 'package:rfq_desk/core/links.dart';
import 'package:rfq_desk/core/outbox.dart';

import '../support/fake_server.dart';

/// The rename ("factory" became "supplier", Nov 2026). This app reads the new names, and says so with every call
/// (`x-names: supplier.2`), so the server answers with them only. A save the app from before left waiting goes as
/// that app sent it: without the header, so the server reads its fields the old way (its own name wins over an
/// echoed one) and answers with the old names beside the new.
(Api, Outbox, FakeServer, MemoryKeepStore) _setup(Map<String, Object?> answers) {
  final server = FakeServer(answers);
  final api = Api(server: 'https://test.example', dio: Dio()..httpClientAdapter = server)..token = 't1';
  api.cache = ReadCache(MemoryKeepStore());
  api.net
    ..probe = (() async => !server.offline)
    ..probeEvery = const Duration(days: 1);
  final store = MemoryKeepStore();
  return (api, Outbox(api, store)..owner = 'me', server, store);
}

String? _names(RequestOptions o) => o.headers['x-names'] as String?;

const _uuid = '0b7e4f2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';

void main() {
  test('every call says the names it reads, a save queued now too', () async {
    final (api, box, server, _) = _setup({
      '/api/suppliers': {'rows': <Object?>[]},
      '/api/expenses': {'id': 'e1'},
    });
    await api.getList('/api/suppliers');
    server.offline = true;
    await (box.chain('Expense')..post('/api/expenses', {'amount': '5'}, idAt: 'id')).send();
    expect(box.steps.single.names, kNames, reason: 'the step remembers the names its body is written in');
    server.offline = false;
    expect(await api.net.check(), isTrue);
    await box.flush();
    expect(
      [for (final c in server.calls) '${c.method} ${c.path} ${_names(c)}'],
      ['GET /api/suppliers supplier.2', 'POST /api/expenses supplier.2'],
    );
    api.net.stop();
  });

  test('a save queued now keeps its names through a restart of the app', () async {
    final (api, box, server, store) = _setup({
      '/api/expenses': {'id': 'e1'},
    });
    server.offline = true;
    await (box.chain('Expense')..post('/api/expenses', {'amount': '5'}, idAt: 'id')).send();
    // The app is closed and opened again: a new outbox reads outbox.json.
    final again = Outbox(api, store)..owner = 'me';
    await again.load();
    expect(again.steps.single.names, kNames);
    server.offline = false;
    expect(await api.net.check(), isTrue);
    await again.flush();
    expect([for (final c in server.calls) '${c.method} ${c.path} ${_names(c)}'], ['POST /api/expenses supplier.2']);
    api.net.stop();
  });

  test('a save goes with the names it was written in, not with today\'s', () async {
    final (api, box, server, store) = _setup({
      '/api/expenses': {'id': 'e1'},
    });
    // Written by a version that read other names than today's (here the compound names only).
    await store.write(
      'outbox.json',
      jsonEncode({
        'steps': [
          {
            'id': 's1',
            'group': 'g1',
            'label': 'Expense',
            'method': 'POST',
            'path': '/api/expenses',
            'owner': 'me',
            'body': {'amount': '5'},
            'fields': <String, Object?>{},
            'idAt': 'id',
            'names': 'supplier',
            'at': '2026-12-01T10:00:00.000',
            'errorData': <String, Object?>{},
          },
        ],
      }),
    );
    await box.load();
    await box.flush();
    expect([for (final c in server.calls) '${c.method} ${c.path} ${_names(c)}'], ['POST /api/expenses supplier']);
    api.net.stop();
  });

  test('a save the app from before left waiting goes as it sent it: no names, its fields, its addresses', () async {
    final (api, box, server, store) = _setup({
      '/api/orders/o1/factory-payments': {'createdId': 'fp1'},
      '/api/factory-payments/fp1/file': {'ok': true},
    });
    // outbox.json as the app from before wrote it: no `names` on its steps.
    Map<String, Object?> step(
      String id,
      String path, {
      Object? body,
      String? fileName,
      String? key,
      String idAt = 'id',
    }) => {
      'id': id,
      'group': 'g1',
      'label': 'Paid Ruian · SO-2026-0001 · CNY 10,000',
      'method': 'POST',
      'path': path,
      'owner': 'me',
      'body': body,
      'fileName': fileName,
      'fields': <String, Object?>{},
      'key': key,
      'idAt': idAt,
      'guard': null,
      'at': '2026-11-20T10:00:00.000',
      'error': null,
      'code': null,
      'errorData': <String, Object?>{},
    };
    await store.write(
      'outbox.json',
      jsonEncode({
        'steps': [
          step(
            's1',
            '/api/orders/o1/factory-payments',
            body: {'factoryId': 'f1', 'amount': '10000'},
            key: 's1',
            idAt: 'createdId',
          ),
          step('s2', '/api/factory-payments/{{tmp:s1}}/file', fileName: 'slip.jpg'),
        ],
        'resolved': <String, Object?>{},
      }),
    );
    await store.writeBytes('fs2.bin', Uint8List.fromList([1, 2, 3]));
    await box.load();
    expect([for (final s in box.steps) s.names], [null, null]);
    await box.flush();
    expect(
      [for (final c in server.calls) '${c.method} ${c.path} ${_names(c)}'],
      ['POST /api/orders/o1/factory-payments null', 'POST /api/factory-payments/fp1/file null'],
    );
    expect(server.sent('POST', '/api/orders/o1/factory-payments'), {'factoryId': 'f1', 'amount': '10000'});
    expect(box.waiting, 0);
    api.net.stop();
  });

  test("its guard is read the old way too: the fields it compares are the old app's", () async {
    final (api, box, server, store) = _setup({
      '/api/orders/o1/flow': {
        'factory': {
          'readyBy': [
            {'factoryId': 'f1', 'readyOn': '2026-11-20'},
          ],
        },
      },
      '/api/orders/o1/details': {'ok': true},
    });
    await store.write(
      'outbox.json',
      jsonEncode({
        'steps': [
          {
            'id': 's1',
            'group': 'g1',
            'label': 'Ready by',
            'method': 'PATCH',
            'path': '/api/orders/o1/details',
            'owner': 'me',
            'body': {'readyBy': <Object?>[]},
            'fields': <String, Object?>{},
            'idAt': 'id',
            'guard': {
              'get': '/api/orders/o1/flow',
              'list': 'factory.readyBy',
              'where': {'factoryId': 'f1'},
              'field': 'readyOn',
              'was': '2026-11-20',
              'yours': '2026-12-01',
            },
            'at': '2026-11-20T10:00:00.000',
            'errorData': <String, Object?>{},
          },
        ],
      }),
    );
    await box.load();
    await box.flush();
    expect(
      [for (final c in server.calls) '${c.method} ${c.path} ${_names(c)}'],
      ['GET /api/orders/o1/flow null', 'PATCH /api/orders/o1/details null'],
    );
    expect(box.waiting, 0, reason: 'nobody changed it: the old field matched');
    api.net.stop();
  });

  test('a link to a supplier opens it in the app, by its address or the one it had', () {
    expect(appPathFor('/suppliers/$_uuid'), '/partners/supplier/$_uuid');
    expect(appPathFor('/factories/$_uuid'), '/partners/supplier/$_uuid');
    expect(appPathFor('/suppliers/$_uuid/offers'), '/partners/supplier/$_uuid');
  });

  test('answers kept by the app from before are not read as today’s', () async {
    final store = MemoryKeepStore();
    final cache = ReadCache(store)..owner = 'https://test.example|t1';
    const url = '/api/suppliers/s1';
    final old = jsonEncode({
      'url': url,
      'at': '2026-11-20T10:00:00.000',
      'data': {
        'factory': {'name': 'Ruian'},
      },
    });
    final oldFile = ReadCache.fileName(cache.owner, url, names: null);
    await store.write(oldFile, old);
    expect(await cache.get(url), isNull);
    expect(await store.read(oldFile), isNull, reason: 'what the app from before kept is dropped, once');
    await cache.put(url, {
      'supplier': {'name': 'Ruian'},
    });
    expect((await cache.get(url))?.data, {
      'supplier': {'name': 'Ruian'},
    });
  });
}
