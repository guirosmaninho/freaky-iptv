const { expect } = require('playwright/test');

async function revealHud(page) {
  const player = page.locator('.player-shell--immersive');
  const hud = player.locator('.hud-controls-shell');
  await expect.poll(async () => {
    const bounds = await player.boundingBox();
    if (!bounds) return false;
    const centerX = bounds.x + bounds.width / 2;
    const centerY = bounds.y + bounds.height / 2;
    await page.mouse.move(centerX - 16, centerY);
    await page.mouse.move(centerX, centerY);
    return hud.evaluate(element => element.classList.contains('hud-controls-shell--visible') &&
      getComputedStyle(element).pointerEvents === 'auto');
  }, { message: 'Moving the pointer over the player should reveal interactive controls' }).toBe(true);
}

async function clickHud(button) {
  const page = button.page();
  const hiddenHud = page.locator('.hud-controls-shell--hidden');
  await page.addLocatorHandler(hiddenHud, () => revealHud(page));
  try {
    await button.click();
  } finally {
    await page.removeLocatorHandler(hiddenHud);
  }
}

module.exports = { revealHud, clickHud };
