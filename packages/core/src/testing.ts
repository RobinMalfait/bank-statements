import { ParseError, type Location } from './error.ts'

// How many times longer `run` takes on an input 4 times as large: about 4 when it reads in linear
// time, about 16 when it's quadratic. Tests compare this instead of milliseconds, because a slow or
// busy machine makes both sizes slower, while it makes a fixed limit fail.
export function growth<T>(input: (size: number) => T, run: (input: T) => unknown, size: number) {
  let small = input(size)
  let large = input(size * 4)

  // The fastest of several turns, because an interruption only ever makes a turn slower, and the
  // first turn also compiles the code
  let fastest = { small: Infinity, large: Infinity }
  for (let turn = 0; turn < 5; turn++) {
    fastest.small = Math.min(
      fastest.small,
      timePerRun(() => run(small))
    )
    fastest.large = Math.min(
      fastest.large,
      timePerRun(() => run(large))
    )
  }

  return fastest.large / fastest.small
}

// In milliseconds. It runs over and over for at least 50 ms, so a busy machine takes about the same
// share of the time from each input: a single run of a few milliseconds is either interrupted or not.
function timePerRun(run: () => void) {
  let start = performance.now()
  let runs = 0
  let elapsed = 0
  do {
    run()
    runs++
    elapsed = performance.now() - start
  } while (elapsed < 50)
  return elapsed / runs
}

// The error a parser throws for `message`, with the location it names: its last `on line 3`, or else
// its `line 3`, or an element at its end such as `in Document/BkToCstmrStmt/Stmt[1]`. The last,
// because a quoted value comes before it and could say `on line` too. Read with a regular
// expression, written apart from the parsers, so a test that compares errors also compares where
// they point.
export function parseError(message: string) {
  let element = / in (Document(\/[A-Za-z0-9[\]]+)*)$/.exec(message)
  let line = /.* on line (\d+)/s.exec(message) ?? / line (\d+)/.exec(message)
  let location: Location | null = element
    ? { type: 'element', path: element[1] }
    : line
      ? { type: 'line', line: Number(line[1]) }
      : null
  return new ParseError(message, location)
}
