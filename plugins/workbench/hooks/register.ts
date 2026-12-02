import type { Register } from 'claude-code'

import { registerRouting } from './routing'

export const register: Register = (on, options) => {
  registerRouting(on, options)
}
