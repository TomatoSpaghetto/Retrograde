export async function openTab(page, tab) {
  const group = await page.$eval(`#tab-${tab}`, (b) => b.closest('.tab-group')?.querySelector('.tab-menu-btn')?.id || null);
  if (group) {
    const open = await page.$eval(`#${group}`, (b) => b.getAttribute('aria-expanded') === 'true');
    if (!open) await page.click(`#${group}`);
    await page.waitForSelector(`#tab-${tab}`, { visible: true });
  }
  await page.click(`#tab-${tab}`);
}
