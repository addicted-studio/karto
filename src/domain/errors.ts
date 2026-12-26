export class FlowError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message)
    this.name = new.target.name
  }
}

export class FrontmatterError extends FlowError {
  constructor(
    message: string,
    code:
      | 'not_utf8'
      | 'no_frontmatter'
      | 'invalid_yaml'
      | 'no_flow_block'
      | 'flow_not_map'
      | 'flow_value_not_scalar'
      | 'refused_key',
  ) {
    super(message, code)
  }
}

export class DuplicateTaskIdError extends FlowError {
  constructor(
    readonly taskId: string,
    readonly paths: string[],
  ) {
    super(
      `Duplicate task id ${taskId} in ${paths.join(', ')}. No file was written`,
      'duplicate_task_id',
    )
  }
}

export class WriteConflictError extends FlowError {
  readonly path: string
  readonly expected: { mtimeNs: string; size: number; sha256: string }
  readonly actual: { mtimeNs: string; size: number; sha256: string } | null
  readonly attempted: Buffer

  constructor(options: {
    path: string
    expected: { mtimeNs: string; size: number; sha256: string } | null
    actual: { mtimeNs: string; size: number; sha256: string } | null
    attempted: Buffer
    message: string
  }) {
    super(options.message, 'write_conflict')
    this.path = options.path
    this.expected = options.expected ?? {
      mtimeNs: '0',
      size: 0,
      sha256: '',
    }
    this.actual = options.actual
    this.attempted = options.attempted
  }
}
