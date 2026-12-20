// Simula o ambiente das functions da Netlify (fuso UTC) ANTES de qualquer
// cálculo de data. Tem que ser o primeiro import de cada arquivo de teste:
// os testes de disponibilidade só valem se passarem com o relógio do
// processo em UTC, igual à produção.
process.env.TZ = "UTC";

export {};
