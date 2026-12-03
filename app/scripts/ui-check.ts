/**
 * Drives the real UI in a headless browser: one host and two players, each with their own embedded wallet.
 * Needs the app (Vite or the server) and a chain it points at.
 *
 *   APP_URL=http://localhost:5173 SHOTS=/tmp/shots npx tsx scripts/ui-check.ts
 *   On Sepolia add WAIT_MS=300000: blocks take 12 seconds and each step is a transaction.
 */
import fs from 'node:fs'
import { type Page, chromium } from 'playwright'

const APP = process.env.APP_URL ?? 'http://localhost:5173'
const SHOTS = process.env.SHOTS
const pages: Record<string, Page> = {}
const WAIT = Number(process.env.WAIT_MS ?? 90_000)
const SECONDS = process.env.SECONDS ?? '16' // thinking time; the app adds the network grace itself

async function main() {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await chromium.launch()
  const open = async (name: string, viewport: { width: number; height: number }) => {
    const page = await (await browser.newContext({ viewport })).newPage()
    pages[name] = page
    page.on('pageerror', (e) => console.log(`[${name}] page error: ${e.message}`))
    page.on('console', (m) => m.type() === 'error' && console.log(`[${name}] console: ${m.text().slice(0, 300)}`))
    return page
  }
  const shot = async (page: Page, name: string) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true })

  const host = await open('host', { width: 1280, height: 860 })
  await host.goto(`${APP}/host/new`)
  await host.getByRole('spinbutton', { name: 'Rounds' }).fill('2')
  await host.getByLabel('Seconds to answer').fill(SECONDS)
  await host.getByText('Seal until the end').click()
  await shot(host, '1-host-setup')
  await host.getByRole('button', { name: 'Create game' }).click()
  await host.waitForURL(/\/host\/\d+$/, { timeout: WAIT })
  const pin = (await host.locator('.pin-display').innerText()).trim()
  console.log(`game created, PIN ${pin}`)

  const players: Page[] = []
  for (const name of ['Ada', 'Bo']) {
    const p = await open(name, { width: 420, height: 860 })
    await p.goto(APP)
    if (name === 'Ada') await shot(p, '2-home')
    await p.getByLabel('Game PIN').fill(pin)
    await p.getByLabel('Nickname').fill(name)
    await p.getByRole('button', { name: 'Join game' }).click()
    await p.waitForURL(/\/play\/\d+$/, { timeout: WAIT })
    players.push(p)
  }
  await host.getByRole('button', { name: /Start with 2 players/ }).waitFor({ timeout: WAIT })
  await players[0].getByText('Your private shuffle is ready.').waitFor({ timeout: WAIT })
  await shot(host, '3-host-lobby')
  await shot(players[0], '4-player-lobby')
  await host.getByRole('button', { name: /Start with 2 players/ }).click()
  await host.waitForTimeout(3500)
  await shot(host, '4b-host-drawing')
  await shot(players[0], '4c-player-drawing')

  for (let round = 1; round <= 2; round++) {
    for (const p of players) await p.getByText(`Question ${round} of 2`).waitFor({ timeout: WAIT })
    if (round === 1) {
      await shot(host, '5-host-question')
      await shot(players[0], '6-player-question')
    }
    await Promise.all(players.map((p) => p.locator('.option').first().waitFor({ timeout: WAIT })))
    if (round === 1) await shot(players[0], '6b-player-answers')
    const orders = await Promise.all(players.map((p) => p.locator('.option').allInnerTexts()))
    console.log(`round ${round} layouts: ${orders.map((o) => o.join(' | ')).join('   vs   ')}`)
    const tapped = Date.now()
    // Both tap straight away: thinking time is running for each of them.
    await players[0].locator('.option').first().click()
    await players[1].locator('.option').nth(1).click()
    if (round === 1) {
      await players[0].waitForTimeout(1400)
      await shot(players[0], '6c-player-sealing')
    }
    await players[0].getByText('Locked in').waitFor({ timeout: WAIT })
    console.log(`round ${round}: answer locked in ${((Date.now() - tapped) / 1000).toFixed(1)}s after the tap`)
    if (round === 1) await shot(players[0], '7-player-locked')
    if (round === 1) {
      await players[0].waitForTimeout(6000)
      await shot(players[0], '7b-player-unsealing')
      await shot(host, '7c-host-unsealing')
    }
    if (round === 1) {
      await host.getByRole('button', { name: 'Next question' }).waitFor({ timeout: WAIT })
      await players[0].getByText('Waiting for the host').waitFor({ timeout: WAIT })
      await players[0].getByText('only you see this').waitFor({ timeout: WAIT })
      await shot(host, '8-host-between')
      await shot(players[0], '9-player-between')
      await host.getByRole('button', { name: 'Next question' }).click()
    }
  }
  await host.getByText('Final podium').waitFor({ timeout: WAIT })
  await host.getByText(/The vault has paid|Nobody scored/).waitFor({ timeout: WAIT })
  await players[0].getByText('Final standings').waitFor({ timeout: WAIT })
  await host.waitForTimeout(2500)
  await shot(host, '10-host-podium')
  await shot(players[0], '11-player-podium')
  await shot(players[1], '12-player2-podium')
  console.log('standings:', (await players[0].locator('.board').innerText()).replace(/\n/g, ' '))
  console.log('UI check passed.')
  await browser.close()
}

main().catch(async (e) => {
  console.error(String(e).split('\n').slice(0, 3).join('\n'))
  // Show what each screen looked like when it went wrong.
  for (const [name, page] of Object.entries(pages)) {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/fail-${name}.png`, fullPage: true }).catch(() => undefined)
    console.error(`--- ${name}: ${(await page.locator('main').innerText().catch(() => '(no page)')).replace(/\n+/g, ' | ').slice(0, 400)}`)
  }
  process.exit(1)
})
