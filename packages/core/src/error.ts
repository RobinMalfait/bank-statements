// Where in a file a parser stopped: a line of a text format, counted from 1 as an editor does, or an
// element of an XML one, such as `Document/BkToCstmrStmt/Stmt[1]/Ntry[2]`
export type Location = { type: 'line'; line: number } | { type: 'element'; path: string }

// A file that doesn't follow its format. The message says what was expected and quotes what was
// found, and `location` says where, so an app can point at it without reading the message.
//
// `null` when nothing in the file points at the problem, such as a value read on its own or a file
// that ends too early. Any other error a parser throws is a bug in the parser.
export class ParseError extends Error {
  location: Location | null

  constructor(message: string, location: Location | null, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'ParseError'
    this.location = location
  }
}
