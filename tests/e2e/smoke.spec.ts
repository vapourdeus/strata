import { expect, test } from '@playwright/test';

test.describe('Strata core workflow smoke test', () => {
  test('empty state -> create project -> canvas note -> finalize -> board -> edit task -> dispatch -> command palette', async ({ page }) => {
    // 1. Claim local owner account and complete initial setup so the browser starts on EmptyWorkspace.
    const claimRes = await page.request.post('/api/access/claim', {
      data: { name: 'Alex Rivera', email: 'alex@strata.local', password: 'strata-e2e-password' },
    });
    expect(claimRes.ok()).toBeTruthy();

    const setupRes = await page.request.post('/api/access/workspace', {
      data: { name: 'Smoke Workspace', mode: 'local', setupDone: true },
    });
    expect(setupRes.ok()).toBeTruthy();

    // Also mark onboarding modal complete so it does not cover the canvas.
    await page.request.post('/api/auth/onboarding/complete', { data: {} }).catch(() => undefined);

    // 2. Initial load / empty state
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /No projects yet/i })).toBeVisible();

    // 3. Create project from EmptyWorkspace
    await page.getByRole('button', { name: /New project/i }).click();
    await expect(page.getByRole('heading', { name: 'Start with your idea' })).toBeVisible();

    // Dismiss onboarding modal if it auto-opened
    const closeSetup = page.getByRole('button', { name: /Skip|Close/i }).first();
    if (await closeSetup.isVisible().catch(() => false)) {
      await closeSetup.click().catch(() => undefined);
    }

    // 3b. Click an empty-canvas board template ("User flow") and confirm it inserts and persists across reload
    const failedWrites: string[] = [];
    page.on('response', (res) => {
      if (res.url().includes('/api/collections/') && res.status() >= 400) {
        failedWrites.push(`${res.status()} ${res.url()}`);
      }
    });
    const userFlowBtn = page.getByRole('button', { name: 'User flow' });
    await expect(userFlowBtn).toBeVisible();
    await userFlowBtn.click();
    await expect(page.getByText('Core user journey')).toBeVisible();
    await expect(page.getByText('Entry point')).toBeVisible();
    await expect(page.getByText('Primary screen', { exact: true })).toBeVisible();
    await page.waitForTimeout(450);
    expect(failedWrites).toEqual([]);
    await page.reload();
    await expect(page.getByText('Core user journey')).toBeVisible();
    await expect(page.getByText('Entry point')).toBeVisible();

    // 4. Add a canvas note
    await page.getByRole('button', { name: 'Add card' }).click();
    const titleInput = page.getByPlaceholder(/Card title|Title/i).first();
    await titleInput.fill('Realtime sync engine');
    const noteInput = page.getByPlaceholder(/Describe|Details|Note/i).first();
    if (await noteInput.isVisible().catch(() => false)) {
      await noteInput.fill('Broadcast workspace deltas over WebSockets with SQLite persistence.');
    }
    await page.getByRole('button', { name: 'Add card' }).last().click();
    await expect(page.getByText('Realtime sync engine')).toBeVisible();

    // 5. Finalize design (local mode)
    await page.getByRole('button', { name: 'Finalize design' }).click();
    await expect(page.getByRole('button', { name: 'Generate brief' })).toBeVisible();
    await page.getByRole('button', { name: 'Generate brief' }).click();

    await expect(page.getByRole('button', { name: 'Confirm and plan the tasks' })).toBeVisible();
    await page.getByRole('button', { name: 'Confirm and plan the tasks' }).click();

    await expect(page.getByRole('button', { name: 'Create tasks' })).toBeVisible();
    await page.getByRole('button', { name: 'Create tasks' }).click();

    // 6. Task appears on Board
    const firstTaskCard = page.getByRole('button', { name: /^T-\d+:/ }).first();
    await expect(firstTaskCard).toBeVisible();

    // 7. Open task modal & edit title
    await firstTaskCard.click();
    const taskDialog = page.getByRole('dialog');
    await expect(taskDialog).toBeVisible();

    const titleHeading = taskDialog.locator('h2').first();
    await titleHeading.click();
    const titleEditInput = taskDialog.locator('input').first();
    await titleEditInput.fill('Implement WebSocket delta sync');
    await titleEditInput.press('Enter');
    await expect(taskDialog.getByRole('heading', { name: 'Implement WebSocket delta sync' })).toBeVisible();

    // 8. Dispatch task (local runner)
    await taskDialog.getByRole('button', { name: /Simulate run|Spawn agent/i }).click();
    await expect(taskDialog).toBeHidden();
    // Dispatching opens the Agents view with the linked task thread
    await expect(page.getByText(/Implement WebSocket delta sync/)).toBeVisible();

    // 9. Command Palette navigation
    await page.keyboard.press('Control+k');
    const paletteInput = page.getByPlaceholder(/Search|Jump|Type a command/i);
    await expect(paletteInput).toBeVisible();
    await paletteInput.fill('Open Canvas');
    await page.getByRole('option', { name: /Open Canvas/i }).first().click();
    await expect(page.getByText('Realtime sync engine')).toBeVisible();
  });
});
