#!/usr/bin/env bun

import { normalizeColorEnvironment } from './agent/terminalColorEnv'

normalizeColorEnvironment()
const { runCli } = await import('./commands/runCli')
void runCli()
