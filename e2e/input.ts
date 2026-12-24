export const deleteAndSubmit = `
const receipts = []
for (const name of ["DELETE", "ENTER"]) {
  const { key, delivery, via, ui } = await muse.input.key(name)
  receipts.push({ key, delivery, via, ui: ui?.kind })
}
return receipts
`;
