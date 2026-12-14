// Guardia de comandos (PreToolUse sobre Bash y PowerShell).
// Hace cumplir las reglas que no se negocian de CLAUDE.md:
// - nunca mostrar ni copiar archivos .env (salvo .env.example) -> se bloquea;
// - el Apps Script no se toca (clasp push / deploy) -> se bloquea;
// - push a git y --confirmo contra la base real -> siempre se pregunta.
let entrada = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => { entrada += d })
process.stdin.on('end', () => {
  let cmd = ''
  try { cmd = String(JSON.parse(entrada)?.tool_input?.command ?? '') } catch { process.exit(0) }

  const decidir = (decision, motivo) => {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: motivo },
    }))
    process.exit(0)
  }

  const sinEjemplo = cmd.replace(/\.env\.example\b/gi, '')
  if (/\.env(\b|\.)/i.test(sinEjemplo)) {
    decidir('deny', 'Bloqueado por la guardia: el comando nombra un archivo .env. Las claves no se muestran ni se copian (CLAUDE.md).')
  }
  if (/\bclasp\s+(push|deploy|undeploy|delete|update)\b/i.test(cmd)) {
    decidir('deny', 'Bloqueado por la guardia: el Apps Script es de solo lectura (CLAUDE.md).')
  }
  if (/\bgit\b[^|;&]*\spush\b/i.test(cmd.replace(/\bstash\s+push\b/gi, 'stash'))) {
    decidir('ask', 'Push a git: cada push necesita el OK explícito de Brian (CLAUDE.md).')
  }
  if (/--confirmo\b/i.test(cmd)) {
    decidir('ask', '--confirmo escribe en la base real: necesita el OK explícito de Brian para esta acción (CLAUDE.md).')
  }
  process.exit(0)
})
