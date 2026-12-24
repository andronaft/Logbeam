import { describe, expect, it } from 'vitest';
import { parseLog } from '../src/lib/logs';
import { findProblems } from '../src/lib/problems';

const find = (...lines: string[]) =>
  findProblems(parseLog(lines.join('\n'))).flatMap(({ file, problems }) =>
    problems.map((p) => `${file}:${p.line}:${p.column ?? '-'} ${p.severity} ${p.message} @${p.at}`),
  );

describe('findProblems', () => {
  it.each([
    ['tsc', "src/app.ts(12,5): error TS2304: Cannot find name 'foo'.", "src/app.ts:12:5 error TS2304: Cannot find name 'foo'."],
    ['tsc --pretty', 'src/app.ts:12:5 - error TS2304: No foo.', 'src/app.ts:12:5 error TS2304: No foo.'],
    ['gcc', "src/main.c:12:5: error: expected ';'", "src/main.c:12:5 error expected ';'"],
    ['gcc fatal', 'src/main.c:1:10: fatal error: x.h: No such file', 'src/main.c:1:10 error x.h: No such file'],
    ['clang warning', 'a.cpp:3:1: warning: unused variable', 'a.cpp:3:1 warning unused variable'],
    ['go build', './cmd/main.go:12:5: undefined: x', 'cmd/main.go:12:5 error undefined: x'],
    ['go vet', 'vet: ./main.go:12:5: undefined: x', 'main.go:12:5 error undefined: x'],
    ['javac', 'src/Foo.java:12: error: cannot find symbol', 'src/Foo.java:12:- error cannot find symbol'],
    ['maven', '[ERROR] /builds/acme/pay/src/Foo.java:[12,5] cannot find symbol', 'src/Foo.java:12:5 error cannot find symbol'],
    ['maven warning', '[WARNING] /x/Foo.java:[12,5] deprecated', '/x/Foo.java:12:5 warning deprecated'],
    ['kotlin 2', 'e: file:///x/Foo.kt:12:5 Unresolved reference', '/x/Foo.kt:12:5 error Unresolved reference'],
    ['kotlin 1', 'w: /x/Foo.kt: (12, 5): Unused', '/x/Foo.kt:12:5 warning Unused'],
    ['msbuild', 'C:\\src\\Foo.cs(12,5): error CS1002: ; expected', 'C:\\src\\Foo.cs:12:5 error CS1002: ; expected'],
    ['mypy', 'pay/a.py:12: error: Bad type  [arg-type]', 'pay/a.py:12:- error Bad type [arg-type]'],
    ['ruff', 'pay/a.py:12:5: F401 `os` imported but unused', 'pay/a.py:12:5 error F401 `os` imported but unused'],
    ['annotation', '::warning file=src/a.js,line=3,col=7,title=x::Unused: a', 'src/a.js:3:7 warning Unused: a'],
    [
      'runner',
      '2026-10-04T10:00:00.0000000Z ##[error]/home/runner/work/r/r/src/a.ts(1,2): error TS1: x',
      'src/a.ts:1:2 error TS1: x',
    ],
  ])('reads %s', (_name, line, expected) => {
    expect(find(line)).toEqual([`${expected} @1`]);
  });

  it('reads rustc, which says where on the next line', () => {
    expect(find('error[E0308]: mismatched types', '  --> src/main.rs:4:5', '   |')).toEqual([
      'src/main.rs:4:5 error mismatched types @1',
    ]);
  });

  it('reads ESLint, which names the file once', () => {
    expect(
      find(
        '/home/runner/work/r/r/src/a.ts',
        "   3:7   error    'x' is assigned but never used  no-unused-vars",
        '  10:1   warning  Unexpected console statement    no-console',
        '',
        '  11:1   error  not a row of that file',
      ),
    ).toEqual([
      "src/a.ts:3:7 error 'x' is assigned but never used no-unused-vars @2",
      'src/a.ts:10:1 warning Unexpected console statement no-console @3',
    ]);
  });

  it('lists a problem printed twice once, and files with errors first', () => {
    const files = findProblems(
      parseLog(
        [
          'b.ts(1,1): warning W1: w',
          'a.ts(2,1): error TS1: x',
          '##[error]a.ts(2,1): error TS1: x',
          'a.ts(9,1): error TS2: y',
        ].join('\n'),
      ),
    );
    expect(files.map((f) => [f.file, f.errors, f.problems.length])).toEqual([
      ['a.ts', 2, 2],
      ['b.ts', 0, 1],
    ]);
  });

  it('leaves ordinary log lines alone', () => {
    expect(
      find(
        '2026-10-04 10:00:00 ERROR db.example.com:5432: error: connection refused',
        'db.example.com:5432: error: connection refused',
        '2026/10/04 10:00:00 main.go:12: started',
        '    pay_test.go:12: got 1, want 2',
        '\t/app/main.go:12 +0x1d',
        '\tat Foo.bar(Foo.java:12)',
        'http://example.com/a.js:12:5: error: x',
        '10:00:00 error something',
        'tests/a.py:12: AssertionError',
      ),
    ).toEqual([]);
  });
});
