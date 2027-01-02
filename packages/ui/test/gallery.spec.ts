import {
  expect,
  test,
  waitForProductFonts,
  type Locator,
  type Page,
} from "../../e2e/visual.js";
import { chooseOption } from "../../e2e/choices.js";
import axe from "axe-core";
import { readFile } from "node:fs/promises";

declare global {
  interface Window {
    axe: typeof axe;
  }
}

const expectNoAxeViolations = async (page: Page) => {
  await page.addScriptTag({ content: axe.source });
  expect(
    await page.evaluate(async () =>
      (await window.axe.run()).violations.map(({ id, nodes }) => ({
        id,
        elements: nodes.map((node) => node.html),
      })),
    ),
  ).toEqual([]);
};

test("media slider keeps its playhead whole at both ends without changing ordinary sliders", async ({
  page,
}) => {
  await page.goto("/#controls");
  const media = page.getByRole("slider", {
    name: "Media position",
    exact: true,
  });
  const amount = page.getByRole("slider", { name: "Amount", exact: true });
  await media.scrollIntoViewIfNeeded();
  await media.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(media).toBeFocused();
  for (const key of ["Home", "End"]) {
    await media.press(key);
    await expect(media).toHaveAttribute(
      "aria-valuenow",
      key === "Home" ? "0" : "1",
    );
    const box = (await media.boundingBox())!;
    const thumb = (await media.locator(".product-slider-thumb").boundingBox())!;
    const ring = await media.evaluate((el) => {
      const css = getComputedStyle(el);
      return {
        width: parseFloat(css.outlineWidth),
        offset: parseFloat(css.outlineOffset),
      };
    });
    await expect(media).toHaveCSS("outline-style", "solid");
    expect(ring.width).toBeGreaterThan(0);
    expect(ring.offset + ring.width).toBeLessThanOrEqual(0);
    expect(thumb.x).toBeGreaterThan(box.x + ring.width);
    expect(thumb.x + thumb.width).toBeLessThan(box.x + box.width - ring.width);
    expect(thumb.y).toBeGreaterThan(box.y + ring.width);
    expect(thumb.y + thumb.height).toBeLessThan(box.y + box.height - ring.width);
  }
  const rail = (await media.locator(".product-slider-rail").boundingBox())!;
  await page.mouse.move(rail.x, rail.y + rail.height / 2);
  await page.mouse.down();
  await page.mouse.move(rail.x + rail.width * 0.37, rail.y + rail.height / 2);
  await page.mouse.up();
  await expect(media).toHaveAttribute("aria-valuenow", "0.37");
  await expect(media).toHaveCSS("outline-style", "none");
  await media.press("ArrowRight");
  await expect(media).toBeFocused();
  await expect(media).toHaveCSS("outline-style", "solid");
  await expect(media).toHaveAttribute("aria-valuenow", "0.38");
  const colors = await media.evaluate((el) => ({
    thumb: getComputedStyle(el.querySelector(".product-slider-thumb")!)
      .backgroundColor,
    fill: getComputedStyle(el.querySelector(".product-slider-fill")!)
      .backgroundColor,
  }));
  expect(colors.thumb).toBe(colors.fill);
  await amount.press("Home");
  await amount.press("ArrowRight");
  await expect(amount).toHaveAttribute("aria-valuenow", "0.01");
  const ordinary = (await amount.boundingBox())!;
  const ordinaryRail = (await amount
    .locator(".product-slider-rail")
    .boundingBox())!;
  expect(ordinaryRail.x).toBe(ordinary.x);
  expect(ordinaryRail.width).toBe(ordinary.width);
});

test("button dropdowns prefer five measured rows below and keep the parent search clear", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 950 });
  for (const kind of ["menu", "select"] as const) {
    for (const [count, detailed] of [
      [3, false],
      [9, false],
      [9, true],
    ] as const) {
      await page.goto("/#controls");
      await waitForProductFonts(page);
      await page.evaluate(
        async ({ kind, count, detailed }) => {
          const fixtureUrl = "/button-dropdown.js";
          const fixture = (await import(
            fixtureUrl
          )) as typeof import("./fixtures/button-dropdown.js");
          fixture.mount(kind, count, detailed);
          const anchor = document.querySelector<HTMLElement>(
            '[data-testid="dropdown-trigger"]',
          )!;
          Object.assign(anchor.style, {
            position: "fixed",
            left: "400px",
            top: "200px",
            width: "240px",
          });
          const search = document.querySelector<HTMLInputElement>(
            'input[type="search"]',
          )!;
          Object.assign(search.style, {
            position: "fixed",
            left: "400px",
            top: "40px",
            width: "300px",
          });
        },
        { kind, count, detailed },
      );
      const trigger = page
        .getByTestId("dropdown-trigger")
        .getByRole(kind === "menu" ? "button" : "combobox", {
          name: "Choices",
          exact: true,
        });
      const surface = page.locator(
        kind === "menu" ? ".dinkster-menu-popover" : ".dinkster-select-list",
      );
      await trigger.click();
      await expect(surface).toBeVisible();
      const needed = await surface.evaluate((element) => {
        const rows = element.querySelectorAll(
          '[role^="menuitem"], [role="option"]',
        );
        const last =
          rows[Math.min(5, rows.length) - 1]!.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          last.bottom -
          element.getBoundingClientRect().top +
          parseFloat(style.paddingBottom) +
          parseFloat(style.borderBottomWidth)
        );
      });
      await page.keyboard.press("Escape");
      await expect(surface).toHaveCount(0);
      for (const spare of [1, -1]) {
        const button = (await trigger.boundingBox())!;
        await page.getByTestId("dropdown-trigger").evaluate(
          (element, top) => {
            element.style.top = `${top}px`;
          },
          950 - 8 - 4 - needed - spare - button.height,
        );
        await trigger.click();
        await expect(surface).toBeVisible();
        const [list, anchor, search] = await Promise.all([
          surface.boundingBox(),
          trigger.boundingBox(),
          page.getByRole("searchbox", { name: "Panel search" }).boundingBox(),
        ]);
        expect(list!.y).toBeGreaterThanOrEqual(search!.y + search!.height);
        if (spare > 0)
          expect(list!.y).toBeGreaterThanOrEqual(anchor!.y + anchor!.height);
        else expect(list!.y + list!.height).toBeLessThanOrEqual(anchor!.y);
        expect(list!.y + list!.height).toBeLessThanOrEqual(950);
        if (spare < 0 && count === 9 && !detailed)
          await page.screenshot({
            path: testInfo.outputPath(`${kind}-above-search-clear.png`),
          });
        await page.getByRole("searchbox", { name: "Panel search" }).click();
        await expect(surface).toHaveCount(0);
      }
      if (count === 9 && !detailed) {
        const button = (await trigger.boundingBox())!;
        const top = 950 - 8 - 4 - 20 - button.height;
        await page.getByTestId("dropdown-trigger").evaluate((element, top) => {
          element.style.top = `${top}px`;
        }, top);
        await page
          .getByRole("searchbox", { name: "Panel search" })
          .evaluate((element, top) => {
            element.style.top = `${top - 4 - 100 - 8 - element.getBoundingClientRect().height}px`;
          }, top);
        await trigger.click();
        await expect(surface).toBeVisible();
        const [list, search] = await Promise.all([
          surface.boundingBox(),
          page.getByRole("searchbox", { name: "Panel search" }).boundingBox(),
        ]);
        expect(list!.y).toBe(search!.y + search!.height + 8);
        expect(list!.height).toBe(100);
        expect(list!.y + list!.height).toBeLessThanOrEqual(top);
        await page.screenshot({
          path: testInfo.outputPath(`${kind}-above-search-bound.png`),
        });
      }
    }
  }
});

for (const control of [
  {
    name: "button",
    selector: ".dinkster-page .dinkster-button:visible",
    route: "#controls",
    key: "Space",
  },
  {
    name: "switch",
    selector: ".dinkster-switch",
    route: "#settings-section",
    key: "Space",
  },
  {
    name: "list row",
    selector: "button.dinkster-row-main",
    route: "#lists",
    key: "Space",
  },
  {
    name: "workflow tab",
    selector: '.tab-select[tabindex="0"]',
    route: "#page-tabs",
    key: "Home",
  },
  {
    name: "section tab",
    selector: '.product-tab[tabindex="0"]',
    route: "#controls",
    key: "Home",
  },
  {
    name: "editor resize line",
    selector: ".dinkster-canvas-editor-resize",
    route: "?page=in-node-editors#canvas",
    key: "ArrowDown",
  },
]) {
  test(`the ${control.name} ring follows keyboard and pointer without losing focus`, async ({
    page,
  }) => {
    await page.goto(`/${control.route}`);
    if (control.name === "section tab") {
      await page.evaluate(() =>
        document.documentElement.setAttribute("data-dinkster-app", ""),
      );
      await page.evaluate(async () => {
        const fixtureUrl = "/control-focus.js";
        const fixture = (await import(
          fixtureUrl
        )) as typeof import("./fixtures/control-focus.js");
        fixture.mount();
      });
    }
    const target = page.locator(control.selector).first();
    await target.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(target).toBeFocused();
    await page.keyboard.press(control.key);
    await expect(target).toHaveCSS("outline-style", "solid");
    await expect(target).toHaveCSS("outline-width", "1px");
    const ringColor = await target.evaluate(
      (element) => getComputedStyle(element).outlineColor,
    );
    await target.click();
    await expect(target).toBeFocused();
    await expect(target).toHaveCSS("outline-style", "none");
    await page.keyboard.press(control.key);
    await expect(target).toBeFocused();
    await expect(target).toHaveCSS("outline-style", "solid");
    await expect(target).toHaveCSS("outline-width", "1px");
    await expect(target).toHaveCSS("outline-color", ringColor);
    // A press outside the control also clears the ring without requiring blur.
    await page.getByRole("heading").first().dispatchEvent("pointerdown");
    await expect(target).toBeFocused();
    await expect(target).toHaveCSS("outline-style", "none");
    if (control.name === "section tab") {
      const curve = page.getByRole("application", { name: "Curve" });
      const border = curve.locator(".dinkster-canvas-curve-border");
      await curve.focus();
      await page.keyboard.press("ArrowRight");
      await expect(border).toHaveCSS("stroke", "rgb(164, 181, 183)");
      await page.getByRole("heading").first().dispatchEvent("pointerdown");
      await expect(curve).toBeFocused();
      await expect(border).toHaveCSS("stroke", "rgb(116, 136, 139)");
      await page.keyboard.press("ArrowRight");
      await expect(curve).toBeFocused();
      await expect(border).toHaveCSS("stroke", "rgb(164, 181, 183)");
    }
  });
}

test("pressed buttons stay cyan while on and keep their labels and widths", async ({
  page,
}) => {
  await page.goto("/#controls");
  for (const label of [
    "Loop media",
    "Loop outlined media",
    "Loop quiet media",
  ]) {
    const button = page.getByRole("button", { name: label, exact: true });
    await expect(button).toHaveAttribute("aria-pressed", "false");
    const width = (await button.boundingBox())!.width;
    await button.click();
    await page.mouse.move(0, 0);
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button).toHaveCSS("color", "rgb(50, 230, 197)");
    await expect(button).toHaveAccessibleName(label);
    expect((await button.boundingBox())!.width).toBe(width);
    await button.hover();
    await expect(button).toHaveCSS("color", "rgb(50, 230, 197)");
    await button.focus();
    await page.keyboard.press("Space");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(button).not.toHaveCSS("color", "rgb(50, 230, 197)");
  }
  for (const label of ["Loop unavailable media", "Loop pending media"]) {
    const button = page.getByRole("button", { name: label, exact: true });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button).toHaveCSS("color", "rgb(50, 230, 197)");
  }
  await page.goto("/#segmented-states");
  const desktop = page.getByRole("button", { name: "Desktop", exact: true });
  const mobile = page.getByRole("button", { name: "Mobile", exact: true });
  const widths = await Promise.all(
    [desktop, mobile].map(
      async (button) => (await button.boundingBox())!.width,
    ),
  );
  for (const [selected, other] of [
    [desktop, mobile],
    [mobile, desktop],
    [desktop, mobile],
  ] as const) {
    await selected.click();
    await page.mouse.move(0, 0);
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    await expect(selected).toHaveCSS("color", "rgb(50, 230, 197)");
    await expect(other).toHaveAttribute("aria-pressed", "false");
    await expect(other).not.toHaveCSS("color", "rgb(50, 230, 197)");
    for (const [index, button] of [desktop, mobile].entries()) {
      expect((await button.boundingBox())!.width).toBe(widths[index]);
    }
  }
});

test("resource history stays named for assistive technology without browser tooltip titles", async ({
  page,
}) => {
  await page.goto("/#resource-usage");
  const card = page.getByRole("region", {
    name: "Compact card memory",
    exact: true,
  });
  const history = card.getByRole("img", { name: /^Last 2 minutes/ });
  await expect(history).toHaveAccessibleName(/8 GB.*14 GB.*12 GB/);
  await history.hover();
  await expect(history.locator("title")).toHaveCount(0);
});

test("tab names show full-name help only when clipped", async ({ page }) => {
  await page.goto("/#page-tabs");
  await page.clock.install();
  const target = page
    .locator(".tab-select")
    .filter({ hasText: "Diner shot" })
    .first();
  const label = target.locator(".tab-title");
  await target.hover();
  await page.clock.fastForward(1000);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.mouse.move(0, 0);
  await label.evaluate((element) => {
    element.style.maxWidth = "24px";
  });
  await target.hover();
  await page.clock.fastForward(1000);
  await expect(page.getByRole("tooltip")).toHaveText("Diner shot");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

test("setting help leaves a stacked value visible and closes before Settings", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto("/#design-rules");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog");
  const value = settings.getByRole("combobox", { name: "Diffusion model precision" });
  await expect(value).toHaveAccessibleDescription(/new processes only/);
  const before = await value.boundingBox();
  await settings.getByRole("button", { name: "About Diffusion model precision" }).press("Enter");
  const tip = page.getByRole("tooltip");
  await expect(tip).toBeVisible();
  const box = (await tip.boundingBox())!;
  expect(box.y + box.height).toBeLessThan(before!.y);
  expect(await value.boundingBox()).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await expect(value).toHaveText("Automatic");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
});

test("icon help uses shared labels and releases the dedicated tooltip gallery", async ({
  page,
}) => {
  await page.goto("/#controls");
  await page.clock.install();
  const add = page.getByRole("button", { name: "Add item", exact: true });
  const tooltip = page.getByRole("tooltip");
  await add.hover();
  await page.clock.fastForward(1000);
  await expect(add).not.toHaveAttribute("title");
  await expect(tooltip).toHaveText("Add item");
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
  await page.getByRole("button", { name: "Remove item", exact: true }).hover();
  await page.clock.fastForward(1000);
  await expect(tooltip).toHaveText("Remove this item");
  await page.evaluate(() => {
    window.location.hash = "#tooltips";
  });
  await expect(tooltip).toHaveCount(0);
  await page
    .getByRole("button", { name: "Memory details", exact: true })
    .hover();
  await page.clock.fastForward(1000);
  await expect(tooltip).toHaveCount(1);
  await expect(tooltip).toContainText("Memory currently in use");
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
});

test("color chooser edits accepted RGB values without changing invalid, disabled or refused values", async ({
  page,
}) => {
  await page.goto("/#color-input");
  const trigger = page.getByRole("button", {
    name: "Brush color",
    exact: true,
  });
  const chosen = page.getByRole("status", { name: "Chosen brush color" });
  const original = await chosen.textContent();
  await expect(
    page.getByRole("button", { name: "Unavailable brush color", exact: true }),
  ).toBeDisabled();
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Color value", exact: true });
  const field = dialog.getByRole("textbox", {
    name: "Color value",
    exact: true,
  });
  await expect(field).toBeFocused();
  await field.fill("#12xx56");
  await page.keyboard.press("Enter");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(
    dialog.getByText("Enter an RGB color as #rrggbb."),
  ).toBeVisible();
  await expect(chosen).toHaveText(original!);
  await field.fill("#FF0000");
  await expect(chosen).toHaveText("#ff0000");
  await expect(field).toHaveValue("#ff0000");
  await expect(field).toHaveAttribute("aria-invalid", "false");
  await page.keyboard.press("Tab");
  await expect(
    dialog.getByRole("slider", { name: "Saturation and value" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(chosen).toHaveText("#ff0303");
  await field.fill("#ff0000");
  const hue = dialog.getByRole("slider", { name: "Hue", exact: true });
  const bounds = (await hue.boundingBox())!;
  await hue.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  await expect(chosen).toHaveText("#00ffff");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await trigger.click();
  await expect(dialog).toHaveCount(0);
  await trigger.click();
  await page
    .getByRole("heading", { name: "Color chooser", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  const refused = page.getByRole("button", {
    name: "Unchanged brush color",
    exact: true,
  });
  await trigger.click();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await hue.focus();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Pick from screen" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog).toHaveCount(0);
  await expect(refused).toBeFocused();
  await refused.click();
  await field.fill("#123456");
  await expect(field).toHaveValue(original!);
  await expect(refused).toHaveText(original!);
  await expect(chosen).toHaveText("#00ffff");
});

test("list rows expand independently of their sibling menu and navigation does not imply expansion", async ({
  page,
}) => {
  await page.goto("/#lists");
  const servers = page.getByRole("list", { name: "Backend servers" });
  const toggle = servers.getByRole("button", {
    name: "This computer Dinkster, 70 node types",
    exact: true,
  });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(
    servers.getByRole("button", { name: "Restart engine", exact: true }),
  ).toBeVisible();
  await servers
    .getByRole("button", { name: "Server actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Change access token", exact: true })
    .click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(
    servers.getByRole("button", { name: "Restart engine", exact: true }),
  ).toHaveCount(0);
  const navigate = page
    .getByRole("list", { name: "Asset folders" })
    .getByRole("button");
  await expect(navigate).not.toHaveAttribute("aria-expanded");
  await expect(navigate).not.toHaveAttribute("aria-controls");
  await expect(navigate).not.toHaveAttribute("aria-pressed");
  await navigate.click();
  await expect(
    page.getByRole("status").filter({ hasText: "Renders opened" }).first(),
  ).toBeVisible();
  const places = page.getByRole("list", {
    name: "Storage places",
    exact: true,
  });
  await expect(places.getByRole("listitem")).toHaveCount(2);
  const outputPath = places.getByRole("button", {
    name: "/home/sam/Dinkster/Outputs",
    exact: true,
  });
  await outputPath.click();
  const fullPath = page.getByRole("dialog", {
    name: "/home/sam/Dinkster/Outputs",
    exact: true,
  });
  await expect(fullPath).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "Renders opened" }).first(),
  ).toBeVisible();
  await expect(
    fullPath.getByRole("button", { name: "Copy", exact: true }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(fullPath).toHaveCount(0);
  await expect(outputPath).toBeFocused();
  await places
    .getByRole("button", { name: "Outputs 24 files", exact: true })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "Outputs opened" }).first(),
  ).toBeVisible();
  const downloads = page.getByRole("list", { name: "Model downloads" });
  const downloadToggle = downloads.getByRole("button", {
    name: "Studio checkpoint Checkpoint 42%",
    exact: true,
  });
  const progress = downloads.getByRole("progressbar", {
    name: "Downloading Studio checkpoint",
    exact: true,
  });
  await expect(downloadToggle).toHaveAttribute("aria-expanded", "false");
  await expect(progress).toBeVisible();
  await expect(progress).toHaveAttribute("aria-valuenow", "0.42");
  expect(
    await progress.evaluate((element) => element.closest("button")),
  ).toBeNull();
  await downloadToggle.click();
  await expect(downloadToggle).toHaveAttribute("aria-expanded", "true");
  await expect(
    downloads.getByText("Download continues when details are closed."),
  ).toBeVisible();
  await expect(progress).toBeVisible();
  await downloadToggle.click();
  await expect(downloadToggle).toHaveAttribute("aria-expanded", "false");
  await expect(progress).toBeVisible();
  const version = page
    .getByRole("list", { name: "Model versions" })
    .getByRole("button", { name: "Studio checkpoint fp16", exact: true });
  await expect(version).toHaveAttribute("tabindex", "-1");
  await expect(version).toHaveAttribute("aria-pressed", "false");
  await page
    .getByRole("button", { name: "Focus version", exact: true })
    .click();
  await expect(version).toBeFocused();
  await page.keyboard.press("Space");
  await expect(version).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Enter");
  await expect(version).toHaveAttribute("aria-pressed", "false");
  await expect(version).not.toHaveAttribute("aria-expanded");
  await expect(version).not.toHaveAttribute("aria-controls");
});

test("stacked form values start on the same line in app and site densities", async ({
  page,
}) => {
  for (const route of ["#field-alignment", "#site-field-alignment"]) {
    await page.goto(`/${route}`);
    await expect(page.getByLabel("Text field", { exact: true })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const origins = [];
    for (const label of [
      "Dropdown",
      "Text field",
      "Password field",
      "Number field",
    ]) {
      origins.push(
        await page.getByLabel(label, { exact: true }).evaluate((control) => {
          const input = control as HTMLInputElement;
          const face = control.closest(".product-number") ?? control;
          const faceLeft = face.getBoundingClientRect().left;
          const value = control.querySelector(".dinkster-canvas-list-label");
          if (value?.firstChild) {
            const range = document.createRange();
            range.setStart(value.firstChild, 0);
            range.setEnd(value.firstChild, 1);
            return { left: range.getBoundingClientRect().left, faceLeft };
          }
          const style = getComputedStyle(input);
          return {
            left:
              input.getBoundingClientRect().left +
              parseFloat(style.borderLeftWidth) +
              parseFloat(style.paddingLeft),
            faceLeft,
          };
        }),
      );
    }
    for (const origin of origins) {
      expect(origin.left - origin.faceLeft).toBe(13);
      expect(origin.left).toBe(origins[0]!.left);
    }
  }
});

test("asset names keep both ends visible after the bundled font loads", async ({
  page,
}) => {
  let releaseFonts!: () => void;
  const fonts = new Promise<void>((resolve) => {
    releaseFonts = resolve;
  });
  await page.route("**/*.woff2", async (route) => {
    await fonts;
    await route.continue();
  });
  try {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto("/#controls", { waitUntil: "domcontentloaded" });
    const field = page.getByLabel("Long picture name", { exact: true });
    await expect(field).toContainText("...");
    expect(await page.evaluate(() => document.fonts.status)).toBe("loading");
    releaseFonts();
    await page.evaluate(() => document.fonts.ready);
    await expect
      .poll(() =>
        field.evaluate((element) => {
          const text = element.querySelector(".dinkster-middle-text")!;
          const range = document.createRange();
          range.selectNodeContents(text.firstElementChild!);
          return range.getBoundingClientRect().width <= text.clientWidth;
        }),
      )
      .toBe(true);
    await expect(field).toHaveText(/^A landscape .*\.\.\..*sunrise\.png$/);
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(field).toHaveText(
      "A landscape overlooking the coast with mountains in the distance at sunrise.png",
    );
  } finally {
    releaseFonts();
  }
});

test("search clearing updates results and returns focus to the editable query", async ({
  page,
}) => {
  await page.goto("/#search-field");
  const query = page.getByRole("searchbox", {
    name: "Search pictures",
    exact: true,
  });
  const clear = page.getByRole("button", {
    name: "Clear picture search",
    exact: true,
  });
  await expect(query).toHaveValue("Portrait");
  await query.fill("Landscape");
  await expect(
    page.getByText("Matching: Landscape", { exact: true }),
  ).toBeVisible();
  await query.press("Tab");
  await expect(clear).toBeFocused();
  await clear.press("Enter");
  await expect(query).toHaveValue("");
  await expect(query).toBeFocused();
  await expect(page.getByText("All pictures", { exact: true })).toBeVisible();
  await expect(clear).toBeHidden();
  await query.fill("A second search");
  await clear.click();
  await expect(query).toHaveValue("");
  await expect(query).toBeFocused();
  await expect(page.getByText("All pictures", { exact: true })).toBeVisible();
});

test("single-line fields match their density while site dialogs keep app field sizing", async ({
  page,
}) => {
  await page.goto("/#controls");
  await page
    .getByRole("textbox", { name: "Display name", exact: true })
    .waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const [density, height] of [
    ["app", 32],
    ["site", 36],
  ] as const) {
    await page.evaluate((density) => {
      document
        .querySelectorAll('[data-density="site"]')
        .forEach((element) => element.removeAttribute("data-density"));
      document
        .querySelector(".dinkster-page")!
        .setAttribute("data-density", density);
    }, density);
    for (const label of ["Display name", "Email address", "Access"]) {
      expect(
        (await page.getByLabel(label, { exact: true }).boundingBox())!.height,
      ).toBe(height);
    }
    expect(
      (await page
        .locator(".dinkster-page .dinkster-button")
        .first()
        .boundingBox())!.height,
    ).toBe(height);
  }
  await page.goto("/#projects");
  await page
    .getByRole("button", { name: "Project actions", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Rename project" });
  expect(
    (await dialog
      .getByRole("textbox", { name: "Name", exact: true })
      .boundingBox())!.height,
  ).toBe(32);
  expect(
    (await dialog
      .getByRole("button", { name: "Save", exact: true })
      .boundingBox())!.height,
  ).toBe(28);
});

test("product dropdowns keep candidates separate from saved values and work inside dialogs", async ({
  page,
}) => {
  await page.goto("/#dropdowns");
  const runtime = page.getByRole("combobox", { name: "Runtime", exact: true });
  await expect(runtime).toHaveAccessibleDescription(
    "The check marks the saved value; the highlight is the keyboard candidate.",
  );
  await expect(
    page.getByRole("combobox", { name: "Unavailable runtime", exact: true }),
  ).toBeDisabled();
  const invalid = page.getByRole("combobox", {
    name: "Invalid runtime",
    exact: true,
  });
  await expect(invalid).toHaveAttribute("aria-invalid", "true");
  await expect(invalid).toHaveAccessibleDescription("Choose a runtime.");
  await runtime.click();
  const list = page.getByRole("listbox");
  await expect(
    list.getByRole("option", { name: "Automatic", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    list.getByRole("option", { name: "Unavailable runtime", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("ArrowDown");
  await expect(runtime).toHaveText("Automatic");
  await expect(runtime).toHaveAttribute(
    "aria-activedescendant",
    (await list
      .getByRole("option", { name: "CPU", exact: true })
      .getAttribute("id"))!,
  );
  await page.keyboard.press("Enter");
  await expect(runtime).toHaveText("CPU");
  await expect(runtime).toBeFocused();
  await expect(list).toHaveCount(0);
  await runtime.press("g");
  await runtime.press("Escape");
  await expect(runtime).toHaveText("CPU");
  await runtime.press("g");
  await runtime.press("Enter");
  await expect(runtime).toHaveText("GPU");
  await runtime.click();
  await page.getByRole("heading", { name: "Dropdowns" }).first().click();
  await expect(list).toHaveCount(0);
  const long = page.getByRole("combobox", { name: "Long list", exact: true });
  await long.press("End");
  const last = page.getByRole("option", {
    name: "Environment 24 - shared production runtime",
    exact: true,
  });
  await expect(last).toBeInViewport();
  await long.press("Enter");
  await expect(long).toHaveText("Environment 24 - shared production runtime");
  const version = page.getByRole("combobox", { name: "Version", exact: true });
  await version.click();
  await page.getByRole("option", { name: "v2.3.1", exact: true }).click();
  await expect(version).toHaveValue("v2.3.1");
  await version.fill("62311654dfa534386e385723f06d9023bcda6b12");
  await version.press("Home");
  await version.press("ArrowRight");
  await version.press("Delete");
  await expect(version).toHaveValue("6311654dfa534386e385723f06d9023bcda6b12");
  await version.press("ArrowDown");
  await version.press("Escape");
  await expect(version).toHaveValue("6311654dfa534386e385723f06d9023bcda6b12");
  await version.press("ArrowDown");
  await version.press("End");
  await version.press("Enter");
  await expect(version).toHaveValue("v2.3.1");
  await expect(list).toHaveCount(0);
  await expect(version).toBeFocused();
  await page.getByRole("button", { name: "Open dropdown dialog" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Runtime choice",
    exact: true,
  });
  const dialogRuntime = dialog.getByRole("combobox", {
    name: "Dialog runtime",
    exact: true,
  });
  await dialogRuntime.click();
  await expect(dialog.getByRole("listbox")).toBeVisible();
  await dialogRuntime.press("Escape");
  await expect(dialog).toBeVisible();
  await dialogRuntime.click();
  await dialog.getByRole("option", { name: "CPU", exact: true }).click();
  expect(
    await dialog
      .locator("form")
      .evaluate((form: HTMLFormElement) => new FormData(form).get("runtime")),
  ).toBe("cpu");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    dialog.getByRole("status").filter({ hasText: "Saved cpu" }),
  ).toBeVisible();
  await expect(page.locator("select")).toHaveCount(0);
});

test("scrolling dropdown candidates follows the pointer without revealing pointer rows, while keys still reveal rows", async ({
  page,
}, testInfo) => {
  for (const name of ["Long list", "App environment", "Canvas environment"]) {
    await page.goto(`/?theme=dark&list=${encodeURIComponent(name)}#dropdowns`);
    await page.evaluate(() => document.fonts.ready);
    if (name === "Canvas environment")
      await page
        .getByRole("button", { name: "Toggle canvas list", exact: true })
        .click();
    const trigger = page.getByRole("combobox", { name, exact: true });
    await trigger.scrollIntoViewIfNeeded();
    if (name !== "Canvas environment") await trigger.click();
    const list =
      name === "Canvas environment"
        ? page.getByRole("listbox", {
            name: "Canvas environment options",
            exact: true,
          })
        : page.locator(`#${await trigger.getAttribute("aria-controls")}`);
    await list.scrollIntoViewIfNeeded();
    const box = (await list.boundingBox())!;
    // A clipped row must not be scrolled fully into view just because it is hovered.
    const point = { x: box.x + box.width / 2, y: box.y + box.height - 9 };
    await page.mouse.move(point.x, point.y);
    const before = await list.evaluate((element) => element.scrollTop);
    await page.mouse.wheel(0, box.height * 3 + 7);
    await expect
      .poll(() => list.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(before);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const scrollTop = await list.evaluate((element) => element.scrollTop);
    const underPointer = () =>
      page.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y)?.closest('[role="option"]')?.id,
        point,
      );
    await expect(list.locator('[data-active="true"]')).toHaveAttribute(
      "id",
      (await underPointer())!,
    );
    await page.mouse.move(point.x + 1, point.y);
    await expect(list.locator('[data-active="true"]')).toHaveAttribute(
      "id",
      (await underPointer())!,
    );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    expect(await list.evaluate((element) => element.scrollTop)).toBe(scrollTop);
    await page.screenshot({
      path: testInfo.outputPath(`${name}-scrolled-dark.png`),
    });
    await page.mouse.move(0, 0);
    await trigger.press("Home");
    await expect(list.getByRole("option").first()).toBeInViewport();
    await trigger.press("End");
    await expect(list.getByRole("option").last()).toBeInViewport();
    await expect(trigger).toHaveAttribute(
      "aria-activedescendant",
      (await list.getByRole("option").last().getAttribute("id"))!,
    );
    const rail = list
      .locator("..")
      .locator(':scope > .dinkster-scrollbar[data-axis="y"]');
    await expect(rail).toBeVisible();
    const last = (await list.getByRole("option").last().boundingBox())!;
    expect(last.x + last.width).toBeLessThanOrEqual(
      (await rail.boundingBox())!.x,
    );
  }
});

test("multiline fields grow, scroll at their height cap, and shrink after deletion", async ({
  page,
}) => {
  await page.goto("/#controls");
  const notes = page.getByRole("textbox", { name: "Notes", exact: true });
  const height = async () => (await notes.boundingBox())!.height;
  for (const density of ["app", "site"]) {
    await page.evaluate((density) => {
      document.documentElement.dataset.density = density;
    }, density);
    for (const value of ["", "One line"]) {
      await notes.fill(value);
      const size = await notes.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          content:
            element.clientHeight -
            parseFloat(style.paddingTop) -
            parseFloat(style.paddingBottom),
          line: parseFloat(style.lineHeight),
        };
      });
      expect(size.content).toBeGreaterThanOrEqual(size.line * 2);
    }
  }
  await notes.fill("One line");
  const short = await height();
  await notes.fill("First\nSecond\nThird\nFourth\nFifth");
  expect(await height()).toBeGreaterThan(short);
  await notes.fill(
    Array.from({ length: 30 }, (_, index) => `Line ${index}`).join("\n"),
  );
  const capped = await height();
  await notes.fill(
    Array.from({ length: 60 }, (_, index) => `Line ${index}`).join("\n"),
  );
  expect(await height()).toBe(capped);
  expect(
    await notes.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);
  await notes.press("Control+End");
  expect(await notes.evaluate((element) => element.scrollTop)).toBeGreaterThan(
    0,
  );
  expect(
    await notes.evaluate((element) => getComputedStyle(element).resize),
  ).toBe("none");
  await notes.fill("One line again");
  expect(await height()).toBe(short);
});

test("the drawn scrollbar replaces the browser bar, follows scrolling, drags and pages", async ({
  page,
}) => {
  await page.goto("/#scrollbars");
  const list = page.locator('[data-example="vertical"]');
  const bar = page.locator(
    '[data-example="vertical"] + .dinkster-scrollbar[data-axis="y"]',
  );
  const thumb = bar.locator(".dinkster-scrollbar-thumb");
  const color = () =>
    thumb.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(
    await list.evaluate((element: HTMLElement) => ({
      native: getComputedStyle(element).scrollbarWidth,
      width: element.offsetWidth - element.clientWidth,
    })),
  ).toEqual({ native: "none", width: 2 });
  await expect(bar).toBeVisible();
  await expect(
    page
      .locator('[data-example="vertical"] ~ .dinkster-scrollbar[data-axis="x"]')
      .first(),
  ).toBeHidden();
  expect(await color()).toBe(await token(page, "--dinkster-border-subtle"));
  const track = (await bar.boundingBox())!;
  const listBox = (await list.boundingBox())!;
  expect(track.x + track.width).toBeCloseTo(listBox.x + listBox.width - 1, 0);
  expect(track.width).toBe(8);
  const row = list.locator("li").first();
  await row.hover();
  const rowBox = (await row.boundingBox())!;
  expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(track.x);

  await list.evaluate((element) => {
    element.scrollTop = (element.scrollHeight - element.clientHeight) / 2;
  });
  await expect
    .poll(async () => (await thumb.boundingBox())!.y - track.y)
    .toBeCloseTo((track.height - (await thumb.boundingBox())!.height) / 2, 0);
  await list.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect
    .poll(async () => (await thumb.boundingBox())!.y)
    .toBeCloseTo(track.y, 0);

  const start = (await thumb.boundingBox())!;
  await page.mouse.move(start.x + 4, start.y + start.height / 2);
  await expect.poll(color).toBe(await token(page, "--dinkster-border-hover"));
  await page.mouse.down();
  await page.mouse.move(start.x + 4, start.y + start.height / 2 + 40, {
    steps: 4,
  });
  expect(await color()).toBe(await token(page, "--dinkster-border-strong"));
  const range = await list.evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  expect(await list.evaluate((element) => element.scrollTop)).toBeCloseTo(
    (40 * range) / (track.height - start.height),
    -1,
  );
  await page.mouse.up();

  const before = await list.evaluate((element) => element.scrollTop);
  await page.mouse.click(track.x + 4, track.y + track.height - 2);
  const pageLength = await list.evaluate(
    (element) => element.clientHeight * 0.875,
  );
  expect(await list.evaluate((element) => element.scrollTop)).toBeCloseTo(
    before + pageLength,
    0,
  );

  const strip = page.locator('[data-example="horizontal"]');
  await expect(
    page.locator(
      '[data-example="horizontal"] ~ .dinkster-scrollbar[data-axis="x"]',
    ),
  ).toBeVisible();
  await expect(
    page.locator(
      '[data-example="horizontal"] + .dinkster-scrollbar[data-axis="y"]',
    ),
  ).toBeHidden();
  await strip.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  const stripThumb = (await page
    .locator(
      '[data-example="horizontal"] ~ .dinkster-scrollbar[data-axis="x"] .dinkster-scrollbar-thumb',
    )
    .boundingBox())!;
  const stripBox = (await strip.boundingBox())!;
  await expect
    .poll(
      async () =>
        (await page
          .locator(
            '[data-example="horizontal"] ~ .dinkster-scrollbar[data-axis="x"] .dinkster-scrollbar-thumb',
          )
          .boundingBox())!.x + stripThumb.width,
    )
    .toBeCloseTo(stripBox.x + stripBox.width - 1, 0);

  const table = page.locator('[data-example="both"]');
  const tableY = page.locator(
    '[data-example="both"] + .dinkster-scrollbar[data-axis="y"]',
  );
  const tableX = page.locator(
    '[data-example="both"] ~ .dinkster-scrollbar[data-axis="x"]',
  );
  await expect(tableY).toBeVisible();
  await expect(tableX).toBeVisible();
  for (const position of [0, 0.37, 1]) {
    await table.evaluate((element, fraction) => {
      element.scrollLeft =
        (element.scrollWidth - element.clientWidth) * fraction;
      element.scrollTop =
        (element.scrollHeight - element.clientHeight) * fraction;
    }, position);
    const viewport = (await table.boundingBox())!;
    expect(viewport.x + viewport.width).toBeLessThanOrEqual(
      (await tableY.boundingBox())!.x,
    );
    expect(viewport.y + viewport.height).toBeLessThanOrEqual(
      (await tableX.boundingBox())!.y,
    );
  }
  await expect
    .poll(async () => {
      const thumb = (await tableY
        .locator(".dinkster-scrollbar-thumb")
        .boundingBox())!;
      return thumb.y + thumb.height;
    })
    .toBeCloseTo(
      (await table.boundingBox())!.y + (await table.boundingBox())!.height,
      0,
    );
  await expect
    .poll(async () => {
      const thumb = (await tableX
        .locator(".dinkster-scrollbar-thumb")
        .boundingBox())!;
      return thumb.x + thumb.width;
    })
    .toBeCloseTo(
      (await table.boundingBox())!.x + (await table.boundingBox())!.width,
      0,
    );
});

test("wheel input over drawn bars scrolls their own surface", async ({
  page,
}) => {
  await page.goto("/#scrollbars");
  const list = page.locator('[data-example="vertical"]');
  const bar = page.locator(
    '[data-example="vertical"] + .dinkster-scrollbar[data-axis="y"]',
  );
  await expect(bar).toBeVisible();
  const track = (await bar.boundingBox())!;
  await page.mouse.move(track.x + 4, track.y + track.height - 2);
  await page.mouse.wheel(0, 123);
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBe(123);
  const thumb = (await bar.locator(".dinkster-scrollbar-thumb").boundingBox())!;
  await page.mouse.move(thumb.x + 4, thumb.y + thumb.height / 2);
  await page.mouse.wheel(0, -43);
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBe(80);

  const strip = page.locator('[data-example="horizontal"]');
  const horizontal = page.locator(
    '[data-example="horizontal"] ~ .dinkster-scrollbar[data-axis="x"]',
  );
  await expect(horizontal).toBeVisible();
  const horizontalBox = (await horizontal.boundingBox())!;
  await page.mouse.move(
    horizontalBox.x + horizontalBox.width / 2,
    horizontalBox.y + 4,
  );
  await page.mouse.wheel(97, 0);
  await expect
    .poll(() => strip.evaluate((element) => element.scrollLeft))
    .toBe(97);
  await page.keyboard.down("Shift");
  await page.mouse.wheel(0, 41);
  await page.keyboard.up("Shift");
  await expect
    .poll(() => strip.evaluate((element) => element.scrollLeft))
    .toBe(138);

  const outer = page.locator('[data-example="nested"]');
  const inner = page.locator('[data-example="nested-list"]');
  const innerBar = page.locator(
    '[data-example="nested-list"] + .dinkster-scrollbar[data-axis="y"]',
  );
  await innerBar.scrollIntoViewIfNeeded();
  const outerBefore = await outer.evaluate((element) => element.scrollTop);
  const innerBox = (await innerBar.boundingBox())!;
  await page.mouse.move(innerBox.x + 4, innerBox.y + innerBox.height / 2);
  await page.mouse.wheel(0, 113);
  await expect
    .poll(() => inner.evaluate((element) => element.scrollTop))
    .toBe(113);
  expect(await outer.evaluate((element) => element.scrollTop)).toBe(
    outerBefore,
  );

  const beforeLine = await list.evaluate((element) => element.scrollTop);
  const lineHeight = await list.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).lineHeight),
  );
  await bar.dispatchEvent("wheel", { deltaY: 2, deltaMode: 1 });
  expect(await list.evaluate((element) => element.scrollTop)).toBeCloseTo(
    beforeLine + 2 * lineHeight,
    0,
  );
  const beforePage = await list.evaluate((element) => element.scrollTop);
  const pageHeight = await list.evaluate((element) => element.clientHeight);
  await bar.dispatchEvent("wheel", { deltaY: 1, deltaMode: 2 });
  expect(await list.evaluate((element) => element.scrollTop)).toBe(
    beforePage + pageHeight,
  );
  await bar.dispatchEvent("wheel", { deltaY: 37, ctrlKey: true });
  expect(await list.evaluate((element) => element.scrollTop)).toBe(
    beforePage + pageHeight,
  );

  await page.goto("/#dropdowns");
  const choice = page.getByRole("combobox", { name: "Long list", exact: true });
  await choice.click();
  const choices = page.locator(
    `[id=${JSON.stringify(await choice.getAttribute("aria-controls"))}]`,
  );
  const candidate = choices.getByRole("option").nth(5);
  await candidate.hover();
  await expect(candidate).toHaveAttribute("data-active", "true");
  const candidateText = (await candidate.textContent())!.trim();
  const inside = (await choices
    .locator('xpath=following-sibling::div[@data-axis="y"]')
    .boundingBox())!;
  const pageBefore = await page.evaluate(
    () => document.scrollingElement!.scrollTop,
  );
  await page.mouse.move(
    inside.x + inside.width / 2,
    inside.y + inside.height / 2,
  );
  await page.mouse.wheel(0, 151);
  await expect
    .poll(() => choices.evaluate((element) => element.scrollTop))
    .toBe(151);
  await expect(choices.locator('[data-active="true"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(
    pageBefore,
  );
  await choice.press("Enter");
  await expect(choice).toHaveText(candidateText);

  await page
    .getByRole("button", { name: "Toggle canvas list", exact: true })
    .click();
  const canvasOptions = page.getByRole("listbox", {
    name: "Canvas environment options",
    exact: true,
  });
  await canvasOptions.scrollIntoViewIfNeeded();
  const canvasCandidate = canvasOptions.getByRole("option").nth(5);
  await canvasCandidate.hover();
  await expect(canvasCandidate).toHaveAttribute("data-active", "true");
  const canvasRail = (await canvasOptions
    .locator('xpath=following-sibling::div[@data-axis="y"]')
    .boundingBox())!;
  const canvasPageBefore = await page.evaluate(
    () => document.scrollingElement!.scrollTop,
  );
  await page.mouse.move(
    canvasRail.x + canvasRail.width / 2,
    canvasRail.y + canvasRail.height / 2,
  );
  await page.mouse.wheel(0, 151);
  await expect
    .poll(() => canvasOptions.evaluate((element) => element.scrollTop))
    .toBe(151);
  await expect(canvasOptions.locator('[data-active="true"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(
    canvasPageBefore,
  );
});

test("every element that scrolls on any gallery page draws the shared scrollbar", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const source = await readFile(
    new URL("../gallery/main.tsx", import.meta.url),
    "utf8",
  );
  const routes = [
    ...new Set(
      Array.from(
        source.matchAll(/route\(\) === '(#[a-z0-9-]+)'/g),
        (match) => match[1]!,
      ),
    ),
  ];
  expect(routes.length).toBeGreaterThan(40);
  const missing: string[] = [];
  for (const route of routes) {
    await page.goto(`/${route}`);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
    missing.push(
      ...(await page.evaluate((route) => {
        const elements = Array.from(document.querySelectorAll("body *"))
          .filter((element) => {
            const style = getComputedStyle(element);
            const scrolls =
              ((style.overflowY === "auto" || style.overflowY === "scroll") &&
                element.scrollHeight > element.clientHeight + 1) ||
              ((style.overflowX === "auto" || style.overflowX === "scroll") &&
                element.scrollWidth > element.clientWidth + 1);
            return scrolls && !element.hasAttribute("data-dinkster-scroll");
          })
          .map(
            (element) =>
              `${route} ${element.tagName.toLowerCase()}.${element.className}`,
          );
        // The document scrolls with overflow visible, so it needs its own visible page bar.
        const root = document.documentElement;
        const documentAxes = [
          ["y", root.scrollHeight - root.clientHeight],
          ["x", root.scrollWidth - root.clientWidth],
        ] as const;
        for (const [axis, range] of documentAxes) {
          if (
            range > 1 &&
            !document.querySelector(
              `.dinkster-scrollbar[data-page][data-axis="${axis}"]:not([hidden])`,
            )
          ) {
            elements.push(`${route} document ${axis}`);
          }
        }
        return elements;
      }, route)),
    );
  }
  expect(missing).toEqual([]);
});

test("run activity distinguishes concurrent running jobs from queued jobs without animation", async ({
  page,
}) => {
  await page.goto("/#controls");
  const one = page.getByRole("img", { name: "1 running", exact: true });
  const many = page.getByRole("img", { name: "3 running", exact: true });
  const queued = page.getByRole("img", { name: "2 queued", exact: true });
  const mixed = page.getByRole("img", {
    name: "3 running, 1 queued",
    exact: true,
  });
  await expect(one).toBeVisible();
  await expect(one).toHaveText("1");
  await expect(many).toHaveText("3");
  await expect(queued).toHaveText("2");
  await expect(mixed).toHaveText("31");
  const ring = one.locator("svg");
  const clock = queued.locator("svg");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await mixed.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
  expect(
    await ring.evaluate((element) => getComputedStyle(element).color),
  ).not.toBe(
    await clock.evaluate((element) => getComputedStyle(element).color),
  );
});

const background = (locator: Locator) =>
  locator.evaluate((element) => getComputedStyle(element).backgroundColor);
const token = (page: Page, name: string) =>
  page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, name);

test("a dimmed button keeps its own body and fades as a whole", async ({
  page,
}) => {
  await page.goto("/#controls");
  const opacity = String(
    Number(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue(
          "--dinkster-interaction-disabled-opacity",
        ),
      ),
    ),
  );
  const look = (locator: Locator) =>
    locator.evaluate((element) => {
      const style = getComputedStyle(element);
      return [
        style.color,
        style.backgroundColor,
        style.borderTopColor,
        style.filter,
      ];
    });
  for (const role of ["Add", "Remove", "Neutral"]) {
    for (const [usableName, fill] of [
      [`${role} dim`, ""],
      [`${role} solid`, " solid"],
    ] as const) {
      const usable = await look(
        page.getByRole("button", { name: usableName, exact: true }),
      );
      const button = page.getByRole("button", {
        name: `${role}${fill} disabled`,
        exact: true,
      });
      await expect(button).toBeDisabled();
      for (const unavailable of ["disabled", "aria-disabled"]) {
        if (unavailable === "aria-disabled")
          await button.evaluate((element: HTMLButtonElement) => {
            element.disabled = false;
            element.setAttribute("aria-disabled", "true");
          });
        await button.hover();
        expect(await look(button)).toEqual(usable);
        await expect(button).toHaveCSS("opacity", opacity);
        await expect(button).toHaveCSS("cursor", "default");
      }
    }
  }
  const usableSolid = await look(
    page.getByRole("button", { name: "Add solid", exact: true }),
  );
  const pending = page.getByRole("button", {
    name: "Add solid pending",
    exact: true,
  });
  await expect(pending).toHaveAttribute("aria-busy", "true");
  expect(await look(pending)).toEqual(usableSolid);
});

test("solid buttons keep readable text from the first enabled frame", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/#controls");
  const luminance = (color: string) => {
    const channels = color
      .match(/[\d.]+/g)!
      .slice(0, 3)
      .map((channel) => {
        const value = Number(channel) / 255;
        return value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4;
      });
    return (
      channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722
    );
  };
  for (const theme of ["dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    for (const role of ["Add", "Remove", "Neutral"]) {
      const button = page.getByRole("button", {
        name: `${role} solid disabled`,
        exact: true,
      });
      await expect(button).toBeDisabled();
      const samples = await button.evaluate(
        async (element: HTMLButtonElement) => {
          const samples: { color: string; background: string }[] = [];
          // Flush the disabled style before enabling, then include the same frame.
          getComputedStyle(element).backgroundColor;
          element.disabled = false;
          for (let frame = 0; frame < 10; frame++) {
            const style = getComputedStyle(element);
            samples.push({
              color: style.color,
              background: style.backgroundColor,
            });
            await new Promise(requestAnimationFrame);
          }
          element.disabled = true;
          return samples;
        },
      );
      for (const sample of samples) {
        const colors = [luminance(sample.color), luminance(sample.background)];
        expect(
          (Math.max(...colors) + 0.05) / (Math.min(...colors) + 0.05),
          `${theme} ${role}: ${JSON.stringify(sample)}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  }
});

for (const width of [1280, 390]) {
  for (const section of [
    "controls",
    "forms",
    "lists",
    "messages",
    "confirmations",
    "account-data",
    "signed-out",
  ]) {
    test(`${section} at ${width}px`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/#${section}`);
      await waitForProductFonts(page);
      if (section === "controls") {
        for (const label of ["Picture", "Video"]) {
          const image = page
            .getByRole("button", { name: label, exact: true })
            .locator("img");
          await expect(image).toHaveAttribute("data-ready", "true");
          await image.evaluate((element: HTMLImageElement) => element.decode());
        }
      }
      // Font metrics feed the gallery's queued list and scrollbar measurements.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }),
      );
      await expect(page.getByRole("main")).toBeVisible();
      if (section === "controls") {
        await page
          .locator(".dinkster-asset-field img")
          .evaluateAll((images) =>
            Promise.all(
              images.map((image) => (image as HTMLImageElement).decode()),
            ),
          );
      }
      if (section === "confirmations") {
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
        await expect(
          page.getByRole("button", { name: "Keep the key", exact: true }),
        ).toBeFocused();
      }
      if (section === "lists") {
        const cards = page
          .getByRole("list", { name: "Storage places", exact: true })
          .getByRole("listitem");
        const first = await cards.nth(0).boundingBox();
        const second = await cards.nth(1).boundingBox();
        expect(second!.y - (first!.y + first!.height)).toBe(8);
        for (const card of await cards.all()) {
          const paint = await card.evaluate((element) => {
            const style = getComputedStyle(element);
            return {
              background: style.backgroundColor,
              radius: style.borderRadius,
              border: style.borderTopWidth,
            };
          });
          expect(paint.background).not.toBe("rgba(0, 0, 0, 0)");
          expect(paint.radius).toBe("8px");
          expect(paint.border).toBe("1px");
          await expect(card).toHaveCSS("padding", "12px");
          const path = card.getByRole("button", { name: /^\// });
          await expect(path).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
          await expect(path).toHaveCSS("border-width", "0px");
          await path.click();
          await page.mouse.move(0, 0);
          await expect(path).toHaveAttribute("aria-expanded", "true");
          await expect(path).toHaveCSS("color", "rgb(50, 230, 197)");
          await expect(path.locator(".dinkster-icon")).toHaveCSS(
            "color",
            "rgb(50, 230, 197)",
          );
          await expect(path).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
          await expect(path).toHaveCSS("border-width", "0px");
          await page.keyboard.press("Escape");
          await expect(path).toHaveAttribute("aria-expanded", "false");
          await expect(path).not.toHaveCSS("color", "rgb(50, 230, 197)");
          await path.evaluate((element) => element.blur());
        }
        await page.evaluate(() => window.scrollTo(0, 0));
        const heading = page
          .getByRole("list", { name: "Places", exact: true })
          .locator(".dinkster-row-heading")
          .first();
        const name = await heading.locator("strong").boundingBox();
        const actions = await heading
          .getByRole("button", { name: "Folder actions" })
          .boundingBox();
        expect(name!.x + name!.width).toBeLessThan(actions!.x);
        expect(actions!.width).toBeLessThanOrEqual(40);
        await expect(page.locator(".dinkster-panel-message img")).toHaveCount(
          0,
        );
        await expect(
          page.getByRole("status").filter({ hasText: "No API keys yet." }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Create key", exact: true }),
        ).toBeEnabled();
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await expect(page).toHaveScreenshot(`${section}-${width}.png`, {
        fullPage: true,
      });
      await expectNoAxeViolations(page);
      expect(errors).toEqual([]);
    });
  }
}

test("setup feedback exposes known fractions, unknown progress and non-dismissable notice tones", async ({
  page,
}) => {
  for (const theme of ["dark"]) {
    await page.goto(`/?theme=${theme}#setup-components`);
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    for (const [label, fraction] of [
      ["Not started", 0],
      ["Downloading", 0.37],
      ["Complete", 1],
    ] as const) {
      const progress = page.getByRole("progressbar", {
        name: label,
        exact: true,
      });
      await expect(progress).toHaveAttribute("aria-valuemin", "0");
      await expect(progress).toHaveAttribute("aria-valuemax", "1");
      await expect(progress).toHaveAttribute("aria-valuenow", String(fraction));
      const box = await progress.boundingBox();
      const fill = await progress.locator("rect").boundingBox();
      expect(box!.height).toBe(4);
      expect(fill!.width / box!.width).toBeCloseTo(fraction, 2);
    }
    const unknown = page.getByRole("progressbar", {
      name: "Preparing",
      exact: true,
    });
    await expect(unknown).not.toHaveAttribute("aria-valuenow");
    const notices = page
      .getByRole("heading", { name: "Standing notices" })
      .locator("..");
    await expect(notices.getByRole("alert")).toHaveText(
      "Setup failed. Check the connection, then try again.",
    );
    await expect(notices.getByRole("note").getByRole("button")).toHaveCount(0);
    const status = notices
      .getByRole("status")
      .filter({ hasText: "Checking the installation..." });
    await expect(status.locator(":scope > .dinkster-icon")).toHaveCount(0);
    await notices
      .getByRole("button", { name: "Check again", exact: true })
      .click();
    await expect(page.locator('p[role="status"]').last()).toHaveText(
      "Checking the installation...",
    );
    for (const motion of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion: motion });
      await expect(unknown.locator("svg")).toHaveCSS(
        "animation-name",
        motion === "reduce" ? "none" : "dinkster-progress-sweep",
      );
      await expect(unknown.locator("svg")).toHaveCSS(
        "opacity",
        motion === "reduce" ? "0.45" : "1",
      );
      await expect(
        page
          .getByRole("progressbar", { name: "Complete", exact: true })
          .locator("svg"),
      ).toHaveCSS("opacity", "1");
      const widths = await unknown.evaluate((element) => [
        element.getBoundingClientRect().width,
        element.querySelector("svg")!.getBoundingClientRect().width,
      ]);
      expect(widths[1]! / widths[0]!).toBeCloseTo(
        motion === "reduce" ? 1 : 0.36,
        2,
      );
    }
    await expectNoAxeViolations(page);
  }
});

test("opt-in menus filter labels and keep keyboard editing, enabled selection and dismissal", async ({
  page,
}, testInfo) => {
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/?theme=dark#menu-filter");
    const trigger = page.getByRole("button", {
      name: "Choose a format",
      exact: true,
    });
    await trigger.click();
    const input = page.getByRole("textbox", { name: "Filter formats" });
    const menu = page.getByRole("menu", { name: "Choose a format" });
    await expect(input).toBeFocused();
    const active = () => menu.locator("[data-active]");
    await expect(active()).toHaveAccessibleName("Image");
    await expect(input).toHaveCSS("outline-style", "none");
    await expect(input).toHaveCSS(
      "border-top-color",
      await token(page, "--dinkster-text-secondary"),
    );
    await expect(active()).toHaveCSS(
      "background-color",
      await token(page, "--dinkster-interaction-hover"),
    );
    await page.screenshot({
      path: testInfo.outputPath(`menu-filter-open-dark-${width}.png`),
    });
    await input.press("ArrowDown");
    await input.press("ArrowDown");
    await expect(active()).toHaveAccessibleName("Audio");
    await expect(input).toBeFocused();
    await page.screenshot({
      path: testInfo.outputPath(`menu-filter-moved-dark-${width}.png`),
    });
    await input.fill("iMaGe");
    await expect(active()).toHaveAccessibleName("Image");
    await expect(menu.getByRole("menuitemradio")).toHaveCount(2);
    await expect(
      menu.getByRole("menuitemradio", { name: "Image", exact: true }),
    ).toBeChecked();
    await expect(
      menu.getByRole("menuitemradio", { name: "Image file", exact: true }),
    ).toHaveAccessibleDescription("An image stored in a file.");
    await expect(
      menu.getByRole("menuitem", { name: "Image sequence" }),
    ).toHaveCount(0);
    await input.press("Home");
    expect(
      await input.evaluate((node: HTMLInputElement) => node.selectionStart),
    ).toBe(0);
    await input.press("End");
    expect(
      await input.evaluate((node: HTMLInputElement) => node.selectionStart),
    ).toBe(5);
    await input.press("ArrowUp");
    await expect(active()).toHaveAccessibleName("Image file");
    await expect(input).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(active()).toHaveAccessibleName("Image");
    await page.keyboard.press("ArrowDown");
    await page.screenshot({
      path: testInfo.outputPath(`menu-filter-filtered-dark-${width}.png`),
    });
    await page.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(
      page.getByRole("status").filter({ hasText: "Image file selected" }),
    ).toBeVisible();
    await trigger.press("ArrowDown");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("");
    await input.fill("sequence");
    await expect(active()).toHaveCount(0);
    await input.press("ArrowDown");
    await input.press("Enter");
    await expect(input).toBeFocused();
    await expect(
      menu.getByRole("menuitem", { name: "Image sequence" }),
    ).toHaveCount(0);
    await input.fill("stored");
    await expect(menu.getByRole("menuitem")).toHaveCount(0);
    await expect(
      page
        .getByRole("status", { name: "", exact: true })
        .filter({ hasText: "No matches" }),
    ).toBeVisible();
    await expect(active()).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath(`menu-filter-empty-dark-${width}.png`),
    });
    await input.press("ArrowDown");
    await input.press("Enter");
    await expect(input).toBeFocused();
    await input.fill("AuD");
    await input.press("Enter");
    await expect(menu).toHaveCount(0);
    await expect(
      page.getByRole("status").filter({ hasText: "Audio selected" }),
    ).toBeVisible();
    await trigger.click();
    await input.press("Escape");
    await expect(trigger).toBeFocused();
    await trigger.click();
    await page
      .getByRole("heading", { name: "Menu filter", exact: true })
      .click();
    await expect(menu).toHaveCount(0);

    await page.setViewportSize({ width, height: 180 });
    await trigger.click();
    const rail = page.locator(
      '.dinkster-menu-popover > .dinkster-scrollbar[data-axis="y"]',
    );
    await expect(rail).toBeVisible();
    const audio = menu.getByRole("menuitem", { name: "Audio", exact: true });
    await audio.hover();
    const row = (await audio.boundingBox())!;
    expect(row.x + row.width).toBeLessThanOrEqual(
      (await rail.boundingBox())!.x,
    );
    await page.screenshot({
      path: testInfo.outputPath(`menu-filter-scrolling-dark-${width}.png`),
    });
    await input.press("Escape");
  }
});

test("a filtered menu retains its keyboard choice and manual scroll when catalog facts arrive", async ({
  page,
}) => {
  await page.goto("/?theme=dark#menu-filter");
  await page.evaluate(async () => {
    const fixtureUrl = "/menu-refresh.js";
    const fixture = (await import(
      fixtureUrl
    )) as typeof import("./fixtures/menu-refresh.js");
    const browser = window as typeof window & {
      refreshMenu: () => void;
    };
    browser.refreshMenu = fixture.mount().refresh;
  });
  const trigger = page.getByRole("button", {
    name: "Choose a source",
    exact: true,
  });
  await trigger.click();
  const input = page.getByRole("textbox", {
    name: "Filter sources",
    exact: true,
  });
  const active = page.getByRole("menu").locator("[data-active]");
  await input.press("ArrowDown");
  await expect(active).toHaveAccessibleName("Audio");
  await page.evaluate(() =>
    (window as typeof window & { refreshMenu: () => void }).refreshMenu(),
  );
  await expect(
    page.getByRole("menuitem", { name: "Audio", exact: true }),
  ).toHaveAccessibleDescription("Catalog ready");
  await expect(active).toHaveAccessibleName("Audio");
  await expect(input).toBeFocused();
  const menu = page.getByRole("group", {
    name: "Choose a source",
    exact: true,
  });
  const last = page.getByRole("menuitem", { name: "Source 40", exact: true });
  await menu.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(last).toBeInViewport({ ratio: 1 });
  await page.evaluate(() =>
    (window as typeof window & { refreshMenu: () => void }).refreshMenu(),
  );
  await expect(last).toHaveAccessibleDescription("Catalog updated");
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(active).toHaveAccessibleName("Audio");
  await expect(input).toBeFocused();
  await input.fill("Image");
  await expect(active).toHaveAccessibleName("Image");
  await input.press("Escape");
  await trigger.click();
  await expect(input).toHaveValue("");
  await expect(active).toHaveAccessibleName("Image");
});

test("described menu choices keep separate accessible descriptions, checks and ordinary item behavior", async ({
  page,
}) => {
  for (const theme of ["dark"]) {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(`/?theme=${theme}#setup-components`);
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      const trigger = page.getByRole("button", {
        name: "Change build",
        exact: true,
      });
      await trigger.scrollIntoViewIfNeeded();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          ),
      );
      await trigger.click();
      const selected = page.getByRole("menuitemradio", {
        name: "Recommended build",
        exact: true,
      });
      const alternative = page.getByRole("menuitemradio", {
        name: "Alternative build",
        exact: true,
      });
      const plain = page.getByRole("menuitem", {
        name: "View build information",
        exact: true,
      });
      await expect(selected).toBeChecked();
      await expect(selected).toHaveAccessibleDescription(
        "Matches the detected graphics card.",
      );
      await expect(alternative).not.toBeChecked();
      await expect(alternative).toHaveAccessibleDescription(
        "Use this build when your driver requires an earlier runtime.",
      );
      const check = selected.locator(".dinkster-canvas-list-check");
      await expect(check).toHaveCSS("color", "rgb(50, 230, 197)");
      await expect(
        alternative.locator(".dinkster-canvas-list-check"),
      ).toHaveCount(0);
      const checkBox = await check.boundingBox();
      const selectedLabel = await selected
        .locator(".dinkster-menu-item-copy")
        .boundingBox();
      expect(checkBox!.x).toBeGreaterThanOrEqual(
        selectedLabel!.x + selectedLabel!.width,
      );
      await expect(plain).not.toHaveAttribute("aria-describedby");
      await expect(plain).toHaveAccessibleName("View build information");
      const labelLefts = await Promise.all(
        [selected, alternative, plain].map((item) =>
          item
            .locator(".dinkster-menu-item-label")
            .evaluate((label) => label.getBoundingClientRect().left),
        ),
      );
      expect(
        Math.max(...labelLefts) - Math.min(...labelLefts),
      ).toBeLessThanOrEqual(0.5);
      const text = alternative.locator(".dinkster-menu-item-description");
      const row = await alternative.boundingBox();
      const description = await text.boundingBox();
      expect(description!.y + description!.height).toBeLessThanOrEqual(
        row!.y + row!.height,
      );
      await page.keyboard.press("ArrowDown");
      await expect(alternative).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("menu", { name: "Change build" }),
      ).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect(
        page
          .getByRole("status", { exact: true })
          .filter({ hasText: "Alternative build selected" }),
      ).toBeVisible();
      await trigger.press("ArrowDown");
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    }
  }
});

test("account values copy exactly, history expands by keyboard and signed-out shell has no empty navigation", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/#account-data");
  await page
    .getByRole("region", { name: "Example API key", exact: true })
    .getByRole("button", { name: "Copy", exact: true })
    .click();
  await expect(
    page.locator(".dinkster-toast").filter({ hasText: "Copied." }),
  ).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "dk_sample_not_a_credential_abcdefghijklmnopqrstuvwxyz0123456789_abcdefghijklmnopqrstuvwxyz0123456789",
  );
  const history = page.getByText("Revoked tokens (1)", { exact: true });
  await expect(
    page.getByText("Old publishing token", { exact: true }),
  ).toBeHidden();
  await history.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Old publishing token", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Space");
  await expect(
    page.getByText("Old publishing token", { exact: true }),
  ).toBeHidden();
  await expect(page.getByText("Release token", { exact: true })).toBeVisible();
  const image = page.getByRole("img", { name: /Example QR code/ });
  expect(
    await image.evaluate(
      (node: HTMLImageElement) => node.complete && node.naturalWidth > 0,
    ),
  ).toBe(true);
  await page
    .getByRole("link", { name: "View shell without account navigation" })
    .click();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Toggle navigation" }),
  ).toHaveCount(0);
  const frame = (await page.locator(".dinkster-shell").boundingBox())!;
  const content = (await page.getByRole("main").boundingBox())!;
  expect(content.x).toBe(frame.x);
  expect(content.width).toBe(frame.width);
  await page.getByRole("link", { name: "Return to the gallery" }).click();
  await expect(page.getByRole("navigation")).toHaveCount(1);
});

test("copy retains focus while the clipboard is pending", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () =>
      new Promise<void>((resolve) => window.setTimeout(resolve, 600));
  });
  await page.goto("/#account-data");
  await page.evaluate(() => document.fonts.ready);
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  const copy = page
    .getByRole("region", { name: "Example API key", exact: true })
    .getByRole("button", { name: "Copy", exact: true });
  await copy.focus();
  await page.keyboard.press("Enter");
  await expect(copy).toBeFocused();
  await expect(copy).toHaveAttribute("aria-busy", "true");
  await expect(copy).toBeDisabled();
  await expect(page).toHaveScreenshot("account-copy-pending.png", {
    fullPage: true,
  });
  await page.clock.runFor(600);
  await expect(copy).toBeFocused();
  await expect(copy).toBeEnabled();
  await expect(page.locator(".dinkster-toast")).toHaveText("Copied.");
});

test("clipboard refusal keeps the value selectable and reports no success", async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error("Clipboard refused");
    };
  });
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/#account-data");
  const value = page.getByRole("region", {
    name: "Example API key",
    exact: true,
  });
  const before = await value.boundingBox();
  const copy = value.getByRole("button", { name: "Copy", exact: true });
  const copyBounds = await copy.boundingBox();
  await copy.click();
  await expect(copy).toHaveAttribute("data-tooltip-label", "Could not copy");
  await expect(copy).toHaveText("Copy");
  expect(await copy.boundingBox()).toEqual(copyBounds);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await value.boundingBox()).toEqual(before);
  await expect(
    page.locator(".dinkster-toast").filter({ hasText: "Copied." }),
  ).toHaveCount(0);
  await page
    .getByRole("region", { name: "Example API key", exact: true })
    .locator("code")
    .evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
    });
  expect(await page.evaluate(() => window.getSelection()!.toString())).toBe(
    "dk_sample_not_a_credential_abcdefghijklmnopqrstuvwxyz0123456789_abcdefghijklmnopqrstuvwxyz0123456789",
  );
  await page.evaluate(() => window.getSelection()!.removeAllRanges());
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot("account-copy-refused-390.png", {
    fullPage: true,
  });
  await expectNoAxeViolations(page);
  await page.clock.runFor(2000);
  await expect(
    value.getByRole("button", { name: "Copy", exact: true }),
  ).toBeVisible();
  const feedback = page.getByRole("region", {
    name: "Copy feedback",
    exact: true,
  });
  await feedback.scrollIntoViewIfNeeded();
  const bounds = await feedback.boundingBox();
  await feedback
    .getByRole("button", { name: "Copy path", exact: true })
    .click();
  await feedback
    .getByRole("button", { name: "Copy image", exact: true })
    .click();
  await expect(
    feedback.getByRole("button", { name: "Copy path", exact: true }),
  ).toHaveAttribute("data-tooltip-label", "Could not copy");
  await page.mouse.move(0, 0);
  await feedback
    .getByRole("button", { name: "Copy image", exact: true })
    .hover();
  await page.clock.runFor(500);
  await expect(
    page.getByRole("tooltip").filter({ hasText: "Could not copy" }),
  ).toBeVisible();
  await feedback
    .getByRole("button", { name: "Copy value", exact: true })
    .click();
  await expect(
    feedback.getByRole("button", { name: "Copy value", exact: true }),
  ).toBeVisible();
  expect(await feedback.boundingBox()).toEqual(bounds);
  await expect(page).toHaveScreenshot("copy-feedback-390.png", {
    fullPage: true,
  });
  await page.clock.runFor(2000);
  await expect(
    feedback.getByRole("button", { name: "Copy path", exact: true }),
  ).toBeVisible();
  await expect(
    feedback.getByRole("button", { name: "Copy image", exact: true }),
  ).toBeVisible();
  await expect(
    feedback.getByRole("button", { name: "Copy value", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tooltip").filter({ hasText: "Could not copy" }),
  ).toHaveCount(0);
  const menus = page.getByRole("region", { name: "Copy menus", exact: true });
  const menu = menus.getByRole("button", { name: "Copy menu", exact: true });
  await menu.click();
  await page
    .getByRole("menuitem", { name: "Copy details", exact: true })
    .click();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await page.clock.runFor(300);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(
    page.getByRole("tooltip").filter({ hasText: "Copy failed" }),
  ).toBeVisible();
  await page.clock.runFor(2000);
  await menus
    .getByText("Right-click for Copy details", { exact: true })
    .click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Copy details", exact: true })
    .click();
  await page.clock.runFor(300);
  await expect(page.getByRole("menu")).toHaveCount(0);
  const toast = page.getByRole("alert");
  await expect(toast).toHaveText("Copy failed");
  await expect(toast.getByRole("button")).toHaveCount(1);
  await page.clock.runFor(10000);
  await expect(toast).toHaveCount(0);
});

test("enabled controls expose actual hover, keyboard focus and pressed states", async ({
  page,
}) => {
  await page.goto("/#controls");
  await expect(
    page.getByRole("button", { name: "Add item", exact: true }),
  ).not.toHaveAttribute("title");
  const samples = page.getByRole("region", {
    name: "Button roles and fills",
    exact: true,
  });
  const button = page.getByRole("button", { name: "Add dim", exact: true });
  await page.mouse.move(0, 0);
  const rest = await background(button);
  await button.hover();
  await expect.poll(() => background(button)).not.toBe(rest);
  const hovered = await background(button);
  await expect(samples).toHaveScreenshot("buttons-hover.png");
  await page.keyboard.press("Tab");
  await button.focus();
  expect(
    await button.evaluate((element) => element.matches(":focus-visible")),
  ).toBe(true);
  await expect(button).toHaveCSS("outline-width", "1px");
  await expect(button).toHaveCSS(
    "outline-color",
    await token(page, "--dinkster-text-secondary"),
  );
  await expect(samples).toHaveScreenshot("buttons-focus.png");
  await button.hover();
  await page.mouse.down();
  expect(await button.evaluate((element) => element.matches(":active"))).toBe(
    true,
  );
  await expect.poll(() => background(button)).not.toBe(hovered);
  await expect(samples).toHaveScreenshot("buttons-pressed.png");
  await page.mouse.up();
  await page.mouse.move(0, 0);
  const solid = page.getByRole("button", { name: "Add solid", exact: true });
  const solidRest = await background(solid);
  await solid.focus();
  await page.keyboard.down("Space");
  expect(await background(solid)).toBe(solidRest);
  expect(
    await solid.evaluate((element) => getComputedStyle(element).filter),
  ).not.toBe("none");
  await page.keyboard.up("Space");
  expect(
    await page
      .getByPlaceholder("Enter a name")
      .evaluate((element) => getComputedStyle(element, "::placeholder").color),
  ).toBe(await token(page, "--dinkster-text-muted"));
  await expect(
    page.getByRole("link", { name: "link to another page" }),
  ).toHaveCSS("color", await token(page, "--dinkster-accent-foreground"));
  const field = page.getByLabel("Display name", { exact: true });
  await field.click();
  await expect(field).toHaveCSS("border-top-width", "1px");
  await expect(field).toHaveCSS(
    "border-top-color",
    await token(page, "--dinkster-text-secondary"),
  );
  await expect(field).toHaveCSS("outline-width", "0px");
  await field.press("a");
  await expect(field).toHaveCSS("outline-width", "0px");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(field).toBeFocused();
  await expect(field).toHaveCSS("outline-width", "0px");
  await expect(field).toHaveCSS(
    "border-top-color",
    await token(page, "--dinkster-text-secondary"),
  );
  await field.click();
  await expect(field).toHaveCSS("outline-width", "0px");
  await expect(field).toHaveCSS(
    "border-top-color",
    await token(page, "--dinkster-text-secondary"),
  );
  await page.keyboard.press("Tab");
  await page.getByLabel("Unchecked option").focus();
  await page.keyboard.press("Space");
  await expect(page.getByLabel("Unchecked option")).toBeChecked();
  await page.getByLabel("First choice").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByLabel("Second choice")).toBeChecked();
  await chooseOption(page.getByLabel("Access", { exact: true }), "Mint only");
  await expect(page.getByLabel("Access", { exact: true })).toHaveText(
    "Mint only",
  );
  await page.getByLabel("Selected unavailable radio").scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(900);
  await expect(page.getByRole("banner")).toBeInViewport();
  await expect(
    page.getByRole("link", { name: "Forms", exact: true }),
  ).toBeInViewport();
  await expect(page).toHaveScreenshot("frame-stays-when-scrolled.png");
});

test("model rows distinguish keyboard focus from selection", async ({
  page,
}) => {
  for (const [theme, keyboard, selected] of [
    ["dark", "rgb(164, 181, 183)", "rgb(50, 230, 197)"],
  ] as const) {
    await page.goto(`/?theme=${theme}#models`);
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
      document.querySelector<HTMLElement>(".dinkster-root")!.dataset.theme =
        theme;
    }, theme);
    const row = page
      .getByRole("button", { name: /^Detail Tweaker XL/ })
      .first();
    await row.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(row).toBeFocused();
    await expect(row).toHaveCSS("outline-color", keyboard);
    await expect(row).toHaveCSS("outline-width", "1px");
    await expect(row).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press("Enter");
    await expect(row).toHaveAttribute("aria-pressed", "true");
    expect(
      await row.evaluate(
        (element) => getComputedStyle(element, "::before").backgroundColor,
      ),
    ).toBe(selected);
    await expect(row).toHaveCSS("outline-color", keyboard);
  }
});

test("page field borders show focus without a second ring", async ({
  page,
}) => {
  for (const theme of ["dark"]) {
    await page.goto(`/?theme=${theme}#controls`);
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    await page.keyboard.press("Tab");
    for (const [label, name, invalid] of [
      ["Display name", "text", false],
      ["Notes", "textarea", false],
      ["Access", "select", false],
      ["Project ID", "invalid", true],
    ] as const) {
      const field = page.getByLabel(label, { exact: true });
      await field.focus();
      await field.hover();
      await expect(field).toHaveCSS("border-top-width", "1px");
      await expect(field).toHaveCSS(
        "border-top-color",
        await token(
          page,
          invalid ? "--dinkster-danger-border" : "--dinkster-text-secondary",
        ),
      );
      await expect(field).toHaveCSS("outline-width", "0px");
      await expect(
        field.locator('xpath=ancestor::div[@class="dinkster-field"][1]'),
      ).toHaveScreenshot(`field-focus-${theme}-${name}.png`);
    }
    const disabled = page.getByLabel("Unavailable field", { exact: true });
    await disabled.focus();
    await expect(disabled).not.toBeFocused();
    await expect(disabled).toHaveCSS(
      "border-top-color",
      await token(page, "--dinkster-border-subtle"),
    );
  }
});

test("quiet text menus keep shared focus, checked selection and dismissal without a resting outline", async ({
  page,
}) => {
  for (const theme of ["dark"]) {
    await page.goto(`/?theme=${theme}#messages`);
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    const section = page
      .getByRole("heading", { name: "Menus", exact: true })
      .locator("..");
    const trigger = section.getByRole("button", { name: /^Type:/ });
    await expect(trigger).toHaveAccessibleName("Type: any type");
    await section.scrollIntoViewIfNeeded();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    await page.mouse.move(0, 0);
    await expect(trigger).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
    await expect(trigger).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const outlined = page.getByRole("button", {
      name: "Package actions",
      exact: true,
    });
    await expect(outlined).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
    await expect(outlined).not.toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    for (const property of [
      "min-height",
      "padding-top",
      "padding-right",
      "padding-bottom",
      "padding-left",
      "color",
    ]) {
      await expect(trigger).toHaveCSS(
        property,
        await outlined.evaluate(
          (element, property) =>
            getComputedStyle(element).getPropertyValue(property),
          property,
        ),
      );
    }
    await expect(trigger.locator("svg")).toHaveCount(1);
    await expect(page).toHaveScreenshot(`quiet-menu-${theme}-rest.png`);
    await trigger.hover();
    await expect(trigger).toHaveCSS(
      "background-color",
      await token(page, "--dinkster-interaction-hover"),
    );
    await expect(page).toHaveScreenshot(`quiet-menu-${theme}-hover.png`);
    await trigger.click();
    const any = section.getByRole("menuitemradio", {
      name: "Any type",
      exact: true,
    });
    await expect(any).toBeChecked();
    await expect(any).toBeFocused();
    await any.hover();
    await expect(any).toHaveCSS(
      "background-color",
      await token(page, "--dinkster-surface-raised"),
    );
    await expect(trigger).toHaveCSS(
      "background-color",
      await token(page, "--dinkster-interaction-pressed"),
    );
    await expect(page).toHaveScreenshot(`quiet-menu-${theme}-open.png`);
    await page.keyboard.press("Escape");
    await expect(section.getByRole("menu")).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await page.mouse.move(0, 0);
    await expect(trigger).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveCSS("outline-style", "solid");
    await expect(page).toHaveScreenshot(`quiet-menu-${theme}-focus.png`);
    await page.keyboard.press("ArrowDown");
    await expect(any).toBeFocused();
    await expect(trigger).toHaveCSS(
      "background-color",
      await token(page, "--dinkster-interaction-pressed"),
    );
    await expect(page).toHaveScreenshot(
      `quiet-menu-${theme}-keyboard-open.png`,
    );
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(trigger).toHaveText("Type: image");
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await trigger.click();
    await expect(
      section.getByRole("menuitemradio", { name: "Image", exact: true }),
    ).toBeChecked();
    await trigger.hover();
    await page.mouse.down();
    await expect(trigger).toHaveCSS(
      "background-color",
      await token(page, "--dinkster-interaction-pressed"),
    );
    await page.mouse.up();
    await expect(section.getByRole("menu")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await expect(trigger).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await trigger.click();
    await section.getByRole("heading").click();
    await expect(section.getByRole("menu")).toHaveCount(0);
    await expect(trigger).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await outlined.click();
    await page.mouse.move(0, 0);
    await expect(section.getByRole("menu")).toBeVisible();
    await expect(outlined).toHaveCSS(
      "background-color",
      await token(page, "--dinkster-action-neutral-pressed"),
    );
    await page.keyboard.press("Escape");
  }
});

test("menu end alignment preserves the trigger edge and viewport containment", async ({
  page,
}, testInfo) => {
  for (const width of [1280, 600, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/?theme=dark#menu-alignment");
    const end = page.getByRole("button", { name: "End actions", exact: true });
    const start = page.getByRole("button", {
      name: "Start actions",
      exact: true,
    });
    await end.click();
    const menu = page.getByRole("menu", { name: "End actions", exact: true });
    await expect(
      menu.getByRole("menuitemradio", {
        name: "Recommended build",
        exact: true,
      }),
    ).toBeFocused();
    const anchor = (await end.boundingBox())!;
    const bounds = (await menu.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(8);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 8);
    if (width === 1280) {
      expect(anchor.x + bounds.width).toBeLessThanOrEqual(width - 8);
      expect(anchor.x + anchor.width - bounds.width).toBeGreaterThanOrEqual(8);
    }
    if (anchor.x + anchor.width - bounds.width >= 8) {
      expect(bounds.x + bounds.width).toBe(anchor.x + anchor.width);
    }
    await page.screenshot({
      path: testInfo.outputPath(`menu-end-${width}.png`),
    });
    await page.keyboard.press("ArrowDown");
    await expect(
      menu.getByRole("menuitemradio", {
        name: "Alternative build",
        exact: true,
      }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    await expect(end).toBeFocused();
    await start.click();
    const startMenu = page.getByRole("menu", {
      name: "Start actions",
      exact: true,
    });
    const startAnchor = (await start.boundingBox())!;
    const startBounds = (await startMenu.boundingBox())!;
    expect(startBounds.x).toBeGreaterThanOrEqual(8);
    expect(startBounds.x + startBounds.width).toBeLessThanOrEqual(width - 8);
    if (startAnchor.x + startBounds.width <= width - 8)
      expect(startBounds.x).toBe(startAnchor.x);
    await page.screenshot({
      path: testInfo.outputPath(`menu-start-${width}.png`),
    });
    await page.keyboard.press("Escape");
    await expect(start).toBeFocused();
    await end.click();
    await page
      .getByRole("heading", { name: "Menu alignment", exact: true })
      .click();
    await expect(menu).toHaveCount(0);
  }
});

test("an unavailable segmented choice keeps its place and name, carries its reason as description and tooltip, and cannot be chosen", async ({
  page,
}) => {
  for (const theme of ["dark"]) {
    await page.goto(`/?theme=${theme}#segmented-states`);
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    const range = page.getByRole("radiogroup", {
      name: "History range",
      exact: true,
    });
    const day = range.getByRole("radio", { name: "Day", exact: true });
    const week = range.getByRole("radio", { name: "Week", exact: true });
    const month = range.getByRole("radio", { name: "Month", exact: true });
    await expect(week).toBeDisabled();
    await expect(week).toHaveAccessibleName("Week");
    await expect(week).toHaveAccessibleDescription("Not enough history yet.");
    await expect(day).not.toHaveAttribute("aria-describedby");
    // The shared tooltip shows the same reason on hover.
    await expect(range.locator(".dinkster-segment").nth(1)).toHaveAttribute(
      "data-tooltip-label",
      "Not enough history yet.",
    );
    await expect(range.locator(".dinkster-segment").nth(0)).not.toHaveAttribute(
      "data-tooltip-label",
    );

    // The option keeps its place and its padded width between the two others.
    const labels = range.locator(".dinkster-segment");
    const dayBox = (await labels.nth(0).boundingBox())!;
    const weekBox = (await labels.nth(1).boundingBox())!;
    const monthBox = (await labels.nth(2).boundingBox())!;
    const weekText = (await labels.nth(1).locator("span").boundingBox())!;
    expect(dayBox.x + dayBox.width).toBeLessThanOrEqual(weekBox.x);
    expect(weekBox.x + weekBox.width).toBeLessThanOrEqual(monthBox.x);
    expect(weekBox.width).toBeGreaterThanOrEqual(weekText.width + 23);

    // Pointer and arrow keys skip it.
    await labels.nth(1).click({ force: true });
    await expect(day).toBeChecked();
    await expect(week).not.toBeChecked();
    await day.focus();
    await page.keyboard.press("ArrowRight");
    await expect(month).toBeChecked();
    await expect(month).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(day).toBeChecked();

    // Dimmed at rest and on hover, with no fill; when it is the checked value it keeps the selected fill, dimmed.
    const secondary = await token(page, "--dinkster-text-secondary");
    const opacity = await page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--dinkster-interaction-disabled-opacity")
        .trim(),
    );
    await labels.nth(1).hover();
    await expect(labels.nth(1)).toHaveCSS("color", secondary);
    await expect(labels.nth(1)).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    expect(
      Number(
        await labels
          .nth(1)
          .evaluate((element) => getComputedStyle(element).opacity),
      ),
    ).toBe(Number(opacity));
    await expect(labels.nth(1).locator("span")).toHaveCSS("opacity", "1");
    const chosen = page.getByRole("radiogroup", {
      name: "Chosen but unavailable",
      exact: true,
    });
    await expect(
      chosen.getByRole("radio", { name: "This workflow", exact: true }),
    ).toBeChecked();
    const selectedFill = await background(
      range.locator(".dinkster-segment").first(),
    );
    expect(selectedFill).not.toBe("rgba(0, 0, 0, 0)");
    const chosenLabel = chosen.locator(".dinkster-segment").first();
    await expect(chosenLabel).toHaveCSS("background-color", selectedFill);
    await expect(chosenLabel).toHaveCSS(
      "color",
      await token(page, "--dinkster-text-primary"),
    );
    expect(
      Number(
        await chosenLabel.evaluate(
          (element) => getComputedStyle(element).opacity,
        ),
      ),
    ).toBe(Number(opacity));

    await page.mouse.move(0, 0);
    await page.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    await expect(
      page.getByRole("region", { name: "Unavailable choices", exact: true }),
    ).toHaveScreenshot(`segmented-states-${theme}.png`);
  }
  await expectNoAxeViolations(page);
});

test("empty panel answers are plain secondary words while notices retain their surface and actions", async ({
  page,
}) => {
  await page.goto("/#lists");
  const empty = page
    .getByRole("status")
    .filter({ hasText: "No API keys yet." });
  await expect(empty).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(empty).toHaveCSS("border-top-width", "0px");
  await expect(empty).toHaveCSS("border-radius", "0px");
  await expect(empty).toHaveCSS("padding", "0px");
  await expect(empty).toHaveCSS(
    "color",
    await token(page, "--dinkster-text-secondary"),
  );
  await expect(empty.locator(":scope > svg")).toHaveCount(0);
  await empty.getByRole("button", { name: "Create key", exact: true }).click();
  await expect(page.locator(".dinkster-toast")).toContainText(
    "Create key chosen",
  );
  const notices = page
    .getByRole("heading", { name: "Panel messages", exact: true })
    .locator("..");
  const warning = notices
    .getByRole("status")
    .filter({ hasText: "Engine not connected" });
  await expect(warning).toHaveCSS(
    "background-color",
    await token(page, "--dinkster-surface-raised"),
  );
  await expect(warning.locator(":scope > svg")).toHaveCount(1);
  await warning.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.locator(".dinkster-toast")).toContainText(
    "Connection retry chosen",
  );
});

test("menus support pointer dismissal, keyboard navigation and immediate sign out", async ({
  page,
}) => {
  await page.goto("/#messages");
  const trigger = page.getByRole("button", {
    name: "Package actions",
    exact: true,
  });
  await trigger.click();
  await expect(
    page.getByRole("menuitem", { name: "View package" }),
  ).toBeFocused();
  await expect(
    page.getByRole("menuitem", { name: "View package" }).locator("kbd"),
  ).toHaveText(["Ctrl+Shift+1"]);
  expect((await page.getByRole("menu").boundingBox())!.x).toBe(
    (await trigger.boundingBox())!.x,
  );
  await expectNoAxeViolations(page);
  await page.getByRole("menu").focus();
  await page.keyboard.press("ArrowUp");
  await expect(
    page.getByRole("menuitem", { name: "Remove package" }),
  ).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("menuitem", { name: "Add version" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("menuitem", { name: "Remove package" }),
  ).toBeFocused();
  await expect(page).toHaveScreenshot("menu-open.png", { fullPage: true });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(trigger).toBeFocused();
  const unavailable = page.getByRole("button", {
    name: "Unavailable actions",
    exact: true,
  });
  await unavailable.click();
  await expect(
    page.getByRole("menu", { name: "Unavailable actions" }),
  ).toHaveCount(0);
  await expect(unavailable).toBeFocused();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await trigger.click();
  await page.getByRole("heading", { level: 1 }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await trigger.click();
  await trigger.click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await trigger.focus();
  await page.keyboard.press("ArrowUp");
  await expect(
    page.getByRole("menuitem", { name: "Remove package" }),
  ).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(
    page.getByText("Package viewed", { exact: true }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await expect(page.locator(".dinkster-toast")).toBeEmpty();
  const account = page
    .getByRole("banner")
    .getByRole("button", { name: "Account menu: Alex Morgan" });
  await expect(account).toContainText("Alex Morgan");
  await account.click();
  const accountMenu = page.getByRole("menu", { name: "Account menu" });
  await expect(accountMenu).toHaveAccessibleDescription(
    "Alex Morgan alex@example.test",
  );
  const accountBounds = (await accountMenu.boundingBox())!;
  const accountTrigger = (await account.boundingBox())!;
  expect(accountBounds.x + accountBounds.width).toBe(
    accountTrigger.x + accountTrigger.width,
  );
  await expect(page).toHaveScreenshot("account-menu-open.png");
  await expectNoAxeViolations(page);
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("Signed out", { exact: true }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await expect(page.locator(".dinkster-toast")).toBeEmpty();
  await page.setViewportSize({ width: 390, height: 900 });
  await trigger.click();
  const bounds = await page.getByRole("menu").boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await expect(page).toHaveScreenshot("mobile-menu-open.png", {
    fullPage: true,
  });
});

test("editable dropdown chooses existing names or retains a new typed name", async ({
  page,
}) => {
  await page.goto("/#controls");
  const name = page.getByRole("combobox", {
    name: "Editable choice",
    exact: true,
  });
  await expect(name).toHaveValue("");
  await name.click();
  await expect(page.getByRole("option")).toHaveText([
    "caption-service",
    "caption-service-work",
    "image-host",
  ]);
  await page.getByRole("option", { name: "image-host", exact: true }).click();
  await expect(name).toHaveValue("image-host");
  await name.click();
  await expect(
    page.getByRole("option", { name: "image-host", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await name.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await name.fill("new-service");
  await name.press("Enter");
  await expect(name).toHaveValue("new-service");
  await name.press("Escape");
  await expect(name).toHaveValue("new-service");
  await name.press("ArrowDown");
  await name.press("Enter");
  await expect(name).toHaveValue("caption-service");
  await name.click();
  await page.getByRole("heading", { name: "Choices", exact: true }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
});

test("secret dialog keeps its title and Close fixed without revealing the combined answer early", async ({
  page,
}) => {
  type FixtureWindow = typeof window & {
    secretDialogState: ReturnType<
      typeof import("./fixtures/secret-dialog.js").mount
    >;
  };
  for (const width of [1440, 390])
    for (const outcome of ["populated", "empty", "failure"])
      for (const namesFirst of [false, true]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/#secrets");
        // The gallery's media-query listener applies density after a resize.
        // Measure read-driven geometry only once that typography is in place.
        await expect(page.locator("html")).toHaveAttribute(
          "data-density",
          width === 390 ? "site" : "app",
        );
        await page.evaluate(async () => {
          const fixtureUrl = "/secret-dialog.js";
          const fixture = (await import(
            fixtureUrl
          )) as typeof import("./fixtures/secret-dialog.js");
          const host = window as FixtureWindow;
          host.secretDialogState = fixture.mount();
        });
        const dialog = page.getByRole("dialog", {
          name: "Set secret",
          exact: true,
        });
        const title = dialog.getByRole("heading");
        const close = dialog.getByRole("button", {
          name: "Close",
          exact: true,
        });
        await expect(dialog).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        const initialTitle = await title.boundingBox();
        const initialClose = await close.boundingBox();
        const undisclosed = async () => {
          await expect(
            dialog.locator('form, input, footer, [role="combobox"]'),
          ).toHaveCount(0);
          await expect(dialog).not.toContainText("selected-service");
          await expect(dialog).not.toContainText("Your account");
          await expect(dialog.getByRole("button")).toHaveCount(1);
        };
        await undisclosed();
        await page.evaluate(
          ({ namesFirst, outcome }) => {
            const state = (window as FixtureWindow).secretDialogState;
            if (namesFirst)
              state.answerNames(
                outcome === "empty" ? [] : ["selected-service"],
              );
            else state.answerAuthority(true);
          },
          { namesFirst, outcome },
        );
        await undisclosed();
        expect(await title.boundingBox()).toEqual(initialTitle);
        expect(await close.boundingBox()).toEqual(initialClose);
        await page.evaluate(
          ({ namesFirst, outcome }) => {
            const state = (window as FixtureWindow).secretDialogState;
            if (outcome === "failure") {
              if (namesFirst) state.refuseAuthority();
              else state.refuseNames();
            } else if (namesFirst) state.answerAuthority(true);
            else
              state.answerNames(
                outcome === "empty" ? [] : ["selected-service"],
              );
          },
          { namesFirst, outcome },
        );
        if (outcome === "failure")
          await expect(
            dialog.getByRole("button", { name: "Retry" }),
          ).toBeVisible();
        else
          await expect(
            dialog.getByLabel("Scope", { exact: true }),
          ).toBeVisible();
        expect(await title.boundingBox()).toEqual(initialTitle);
        expect(await close.boundingBox()).toEqual(initialClose);
        await page.evaluate(() =>
          (window as FixtureWindow).secretDialogState.dispose(),
        );
      }
});

test("secret form masks credentials, retains failed edits, and clears them after save or cancel", async ({
  page,
}) => {
  await page.goto("/#secrets");
  await page.clock.install();
  await page.getByText("Reject the next secret save", { exact: true }).click();
  const open = page.getByRole("button", {
    name: "Set caption-service",
    exact: true,
  });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Set secret" });
  const value = dialog.getByLabel("Secret value", { exact: true });
  const save = dialog.getByRole("button", { name: "Save secret", exact: true });
  await expect(save).toBeDisabled();
  await expect(value).toHaveAttribute("type", "password");
  await expect(dialog.getByLabel("Scope")).toHaveCount(0);
  await expect(dialog).not.toContainText("Available to your runs");
  await expect(
    dialog.getByRole("option", { name: "Deployment", exact: true }),
  ).toHaveCount(0);
  await value.fill("private-gallery-credential");
  await expect(dialog).not.toContainText("private-gallery-credential");
  await expect(dialog.locator("footer").getByRole("button")).toHaveText([
    "Cancel",
    "Save secret",
  ]);
  const actionWidth = (button: Locator) =>
    button.evaluate((element) => element.getBoundingClientRect().width);
  const width = await actionWidth(save);
  const icon = save.locator('svg[aria-hidden="true"]');
  await expect(icon).toBeVisible();
  await save.click();
  const saving = dialog.getByRole("button", { name: "Saving...", exact: true });
  await expect(saving).toBeDisabled();
  expect(await actionWidth(saving)).toBe(width);
  await expect(saving.locator("svg")).toHaveCount(0);
  await expect(saving.locator(".dinkster-spinner")).toBeVisible();
  await page.clock.fastForward(601);
  await expect(dialog.getByRole("alert")).toContainText(
    "Could not save this secret. Secret access is not permitted.",
  );
  await expect(value).toHaveValue("private-gallery-credential");
  const retry = dialog.getByRole("button", { name: "Retry", exact: true });
  // Finish the refusal's queued layout before comparing retry geometry.
  await page.clock.runFor(32);
  const retryBounds = await retry.boundingBox();
  await expect(retry.locator('svg[aria-hidden="true"]')).toBeVisible();
  await retry.click();
  await expect(retry).toHaveAttribute("aria-busy", "true");
  await expect(retry.locator(".dinkster-spinner")).toBeVisible();
  expect(await retry.boundingBox()).toEqual(retryBounds);
  await expect(dialog.getByRole("alert")).toContainText(
    "Could not save this secret. Secret access is not permitted.",
  );
  await page.clock.fastForward(601);
  await expect(dialog).toHaveCount(0);
  await open.click();
  await expect(value).toHaveValue("");
  await value.fill("cancel-this-value");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await open.click();
  await expect(value).toHaveValue("");
  await page.keyboard.press("Escape");
  await page.getByText("Administrator", { exact: true }).click();
  await open.click();
  const scope = dialog.getByRole("combobox", { name: "Scope", exact: true });
  await expect(scope).toHaveText("Your account");
  await scope.click();
  await page.getByRole("option", { name: "Deployment", exact: true }).click();
  await expect(scope).toHaveText("Deployment");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await open.click();
  await expect(scope).toHaveText("Your account");
  await expect(value).toHaveValue("");
});

test("removing a personal secret confirms its fallback, retains refusals and requires a second action", async ({
  page,
}) => {
  await page.goto("/#secrets");
  await page.clock.install();
  await page.getByText("Personal value set", { exact: true }).click();
  await page
    .getByText("Deployment fallback available", { exact: true })
    .click();
  await page.getByText("Reject the next removal", { exact: true }).click();
  const open = page.getByRole("button", {
    name: "Set caption-service",
    exact: true,
  });
  await open.click();
  let dialog = page.getByRole("dialog", { name: "Set secret", exact: true });
  await dialog
    .getByLabel("Secret value", { exact: true })
    .fill("discard-before-removing");
  await dialog
    .getByRole("button", { name: "Remove secret", exact: true })
    .click();
  dialog = page.getByRole("dialog", {
    name: 'Remove your value for "caption-service"?',
    exact: true,
  });
  await expect(dialog).toContainText(
    "Runs will use the deployment value instead.",
  );
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  await expect(
    page.getByLabel("Personal value set", { exact: true }),
  ).toBeChecked();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Set secret", exact: true });
  await expect(dialog.getByLabel("Secret value", { exact: true })).toHaveValue(
    "",
  );
  await dialog
    .getByRole("button", { name: "Remove secret", exact: true })
    .click();
  dialog = page.getByRole("dialog", {
    name: 'Remove your value for "caption-service"?',
    exact: true,
  });
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeDisabled();
  await page.clock.fastForward(601);
  await expect(dialog).toContainText("Could not remove this secret.");
  await expect(dialog).not.toContainText("Synthetic private refusal");
  await expect(
    page.getByLabel("Personal value set", { exact: true }),
  ).toBeChecked();
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await page.clock.fastForward(601);
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByLabel("Personal value set", { exact: true }),
  ).not.toBeChecked();
  await open.click();
  dialog = page.getByRole("dialog", { name: "Set secret", exact: true });
  await expect(
    dialog.getByRole("button", { name: "Remove secret", exact: true }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByText("Personal value set", { exact: true }).click();
  await page
    .getByText("Deployment fallback available", { exact: true })
    .click();
  await open.click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Remove secret", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "Nodes that require this secret will not run until it is set again.",
  );
});

test("forms retain edits after refusal and disable save after undo and successful save", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  await page.goto("/#forms");
  const name = page.getByLabel("Display name", { exact: true });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await name.fill("New name");
  await expect(save).toBeEnabled();
  await name.fill("Alex Morgan");
  await expect(save).toBeDisabled();
  await name.fill("Another name");
  await page.getByRole("button", { name: "Undo changes" }).click();
  await expect(name).toHaveValue("Alex Morgan");
  await expect(save).toBeDisabled();
  await page.getByText("Reject the next save", { exact: true }).click();
  await expect(page.getByLabel("Reject the next save")).toBeChecked();
  await name.fill("Retained name");
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(save).toBeDisabled();
  await expect(save).toBeFocused();
  await page.clock.runFor(600);
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(name).toHaveValue("Retained name");
  await expect(save).toBeEnabled();
  await expect(save).toBeFocused();
  await page.clock.runFor(32);
  await expect(page).toHaveScreenshot("form-rejected.png", { fullPage: true });
  await page.getByText("Reject the next save", { exact: true }).click();
  await expect(page.getByLabel("Reject the next save")).not.toBeChecked();
  await page
    .getByText("Refuse the next name as taken", { exact: true })
    .click();
  await expect(page.getByLabel("Refuse the next name as taken")).toBeChecked();
  await save.click();
  await page.clock.runFor(600);
  await expect(page.getByText("That name is taken.")).toBeVisible();
  await expect(page.getByText("Changes could not be saved")).toHaveCount(1);
  await page.getByRole("button", { name: "Dismiss error" }).click();
  await save.click();
  await page.clock.runFor(600);
  await expect(page.getByText("Changes could not be saved")).toHaveCount(0);
  await expect(name).toHaveValue("Retained name");
  await expect(save).toBeEnabled();
  await expect(page).toHaveScreenshot("form-field-refused.png", {
    fullPage: true,
  });
  await page
    .getByText("Refuse the next name as taken", { exact: true })
    .click();
  await expect(
    page.getByLabel("Refuse the next name as taken"),
  ).not.toBeChecked();
  await save.focus();
  await page.keyboard.press("Enter");
  await page.clock.runFor(600);
  await expect(page.getByText("No unsaved changes")).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(save).toBeFocused();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByText("Show my email on my profile", { exact: true }).click();
  await expect(page.getByLabel("Show my email on my profile")).toBeChecked();
  await expect(save).toBeEnabled();
  await page.getByText("Show my email on my profile", { exact: true }).click();
  await expect(
    page.getByLabel("Show my email on my profile"),
  ).not.toBeChecked();
  await expect(save).toBeDisabled();

  await page.goto("/#form-actions");
  const accountName = page.getByRole("textbox", {
    name: "Account name",
    exact: true,
  });
  const undo = page.getByRole("button", { name: "Undo changes", exact: true });
  await expect(save).toHaveCount(0);
  await expect(undo).toHaveCount(0);
  await accountName.fill("Morgan");
  await expect(save).toBeEnabled();
  await undo.click();
  await expect(accountName).toHaveValue("Alex Morgan");
  await expect(save).toHaveCount(0);
  await accountName.fill("Saved name");
  await save.click();
  await expect(save).toHaveCount(0);
  await accountName.fill("Other name");
  await undo.click();
  await expect(accountName).toHaveValue("Saved name");
  await expect(undo).toHaveCount(0);
});

test("toasts expire and can be dismissed; notices cannot be dismissed", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
  await page.goto("/#messages");
  await expect(page.getByRole("note").getByRole("button")).toHaveCount(0);
  const region = page.locator(".dinkster-toast");
  await expect(region).toHaveRole("status");
  await expect(region).toBeEmpty();
  await page.getByRole("button", { name: "Show success toast" }).click();
  await expect(region).toHaveText("Changes saved", { useInnerText: true });
  await page.clock.runFor(32);
  // Keep the actual CSS halfway frame without letting screenshot animation cleanup finish it.
  await region
    .locator(".dinkster-toast-lifetime:visible")
    .evaluate(async (bar) => {
      for (const animation of bar.getAnimations()) {
        animation.pause();
        await animation.ready;
        animation.currentTime = 2500;
        animation.playbackRate = 0;
      }
    });
  await expect(page).toHaveScreenshot("toast-visible.png", { fullPage: true });
  await page.clock.resume();
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "Dismiss notification" }).focus();
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  await page.getByRole("button", { name: "Show success toast" }).click();
  await page.getByRole("button", { name: "Show success toast" }).focus();
  await page.clock.fastForward(2000);
  await page.getByRole("button", { name: "Dismiss notification" }).focus();
  await page.clock.fastForward(6000);
  await expect(
    page.getByRole("button", { name: "Dismiss notification" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Show success toast" }).focus();
  await page.clock.fastForward(2999);
  await expect(region).toHaveText("Changes saved", { useInnerText: true });
  await page.clock.fastForward(1);
  await page.clock.fastForward(200);
  await expect(region).toBeEmpty();
  await page.getByRole("button", { name: "Show success toast" }).click();
  await page.clock.runFor(32);
  await region.locator(".dinkster-toast-message:visible").hover();
  await page.clock.fastForward(6000);
  await expect(region).toHaveText("Changes saved", { useInnerText: true });
  await page.mouse.move(0, 0);
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await page.clock.fastForward(200);
  await page.getByRole("button", { name: "Dismiss error" }).click();
  await expect(page.getByRole("alert")).toHaveCount(1);
  await page.getByRole("button", { name: "Show success toast" }).click();
  await expect(
    page.getByRole("button", { name: "Dismiss notification" }),
  ).toBeVisible();
  await page.clock.fastForward(4000);
  await page.getByRole("button", { name: "Show success toast" }).click();
  await page.clock.fastForward(4999);
  await expect(
    page.getByRole("button", { name: "Dismiss notification" }),
  ).toBeVisible();
  await page.clock.fastForward(1);
  await page.clock.fastForward(200);
  await expect(
    page.getByRole("button", { name: "Dismiss notification" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Show success toast" }).click();
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await page.clock.fastForward(200);
  await expect(
    page.getByRole("button", { name: "Dismiss notification" }),
  ).toHaveCount(0);
});

test("dialog contains focus, Escape restores its opener and removal requires confirmation", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  await page.goto("/#confirmations");
  const opener = page.getByRole("button", { name: "Review removal" });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: 'Remove "Studio B"?' });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Remove backend", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveScreenshot("dialog-open.png", { fullPage: true });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await page.keyboard.press("Shift+Tab");
  expect(
    await dialog.evaluate((element) =>
      element.contains(document.activeElement),
    ),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await opener.click();
  const remove = dialog.getByRole("button", {
    name: "Remove backend",
    exact: true,
  });
  await remove.focus();
  await page.keyboard.press("Enter");
  await expect(remove).toBeDisabled();
  await expect(remove).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  for (let press = 0; press < 4; press += 1)
    await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(page).toHaveScreenshot("dialog-pending.png", { fullPage: true });
  await page.clock.runFor(600);
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByText("Item removed", { exact: true }).first(),
  ).toBeVisible();
  await page.clock.runFor(5000);
  await page.clock.runFor(200);
  await expect(page.locator(".dinkster-toast")).toBeEmpty();
  await page.clock.resume();
  await page.setViewportSize({ width: 390, height: 900 });
  await opener.click();
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page).toHaveScreenshot("dialog-open-390.png");
});

test("pending confirmation dismissal controls dim without a page root and recover when work ends", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  await page.goto("/#confirmations");
  // The app mounts dialogs outside a page root; the gallery body normally masks that context.
  await page.evaluate(() => document.body.classList.remove("dinkster-root"));
  const opener = page.getByRole("button", {
    name: "Review removal",
    exact: true,
  });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: 'Remove "Studio B"?' });
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  const action = dialog.getByRole("button", {
    name: "Remove backend",
    exact: true,
  });
  await action.click();
  await expect(close).toHaveCount(0);
  await expect(cancel).toBeDisabled();
  await expect(cancel).toHaveCSS("opacity", "0.45");
  await cancel.dispatchEvent("click");
  await expect(dialog).toBeVisible();
  await expect(action).toHaveAttribute("aria-busy", "true");
  await expect(action).toHaveCSS("opacity", "0.45");
  await expect(action.locator(".dinkster-spinner")).toBeVisible();
  for (let press = 0; press < 4; press += 1)
    await page.keyboard.press("Escape");
  await page.mouse.click(1, 1);
  await expect(dialog).toBeVisible();
  await page.clock.runFor(600);
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(cancel).toBeEnabled();
  await expect(close).toBeEnabled();
  await cancel.click();
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await page
    .getByRole("button", { name: "Review working", exact: true })
    .click();
  await expect(dialog.getByRole("status")).toHaveText("Working...");
  await expect(cancel).toHaveCount(0);
  await expect(action).toHaveCount(0);
  await expect(close).toHaveCount(0);
  await page.clock.runFor(600);
  await expect(cancel).toBeEnabled();
  await expect(action).toBeEnabled();
  await expect(close).toBeEnabled();
  await cancel.click();
});

test("wide dialogs use their own width and preserve narrow margins and dismissal", async ({
  page,
}) => {
  await page.goto("/#confirmations");
  for (const width of [1280, 800, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole("button", { name: "Review removal" }).click();
    const regular = page.getByRole("dialog", { name: 'Remove "Studio B"?' });
    await expect(regular).toHaveAttribute("data-size", "confirmation");
    const regularBounds = (await regular.boundingBox())!;
    if (width >= 800) expect(regularBounds.width).toBe(460);
    else {
      expect(regularBounds.x).toBeGreaterThanOrEqual(16);
      expect(regularBounds.width).toBeGreaterThanOrEqual(width - 36);
    }
    await page.keyboard.press("Escape");
    const opener = page.getByRole("button", { name: "Open wide dialog" });
    await opener.click();
    const wide = page.getByRole("dialog", { name: "Diagnostics" });
    await expect(wide).toHaveAttribute("data-size", "wide");
    const bounds = (await wide.boundingBox())!;
    if (width === 1280) expect(bounds.width).toBe(960);
    else expect(bounds.width).toBeGreaterThanOrEqual(width - 36);
    expect(bounds.x).toBeGreaterThanOrEqual(16);
    expect(width - bounds.x - bounds.width).toBeGreaterThanOrEqual(16);
    expect(
      await wide.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await expect(wide.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(wide.getByRole("button", { name: "Close" })).toBeFocused();
    await expectNoAxeViolations(page);
    if (width !== 800)
      await expect(page).toHaveScreenshot(`dialog-wide-${width}.png`);
    await page.keyboard.press("Escape");
    await expect(wide).toHaveCount(0);
    await expect(opener).toBeFocused();
    await opener.click();
    await wide.getByRole("button", { name: "Close" }).click();
    await expect(wide).toHaveCount(0);
    await expect(opener).toBeFocused();
  }
});

test("a refused save and an open dialog have no accessibility violations", async ({
  page,
}) => {
  await page.goto("/#forms");
  await page.getByText("Reject the next save", { exact: true }).click();
  await expect(page.getByLabel("Reject the next save")).toBeChecked();
  await page
    .getByText("Refuse the next name as taken", { exact: true })
    .click();
  await expect(page.getByLabel("Refuse the next name as taken")).toBeChecked();
  await page.getByLabel("Display name", { exact: true }).fill("Taken name");
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(page.getByText("Changes could not be saved")).toBeVisible();
  await page.getByText("Reject the next save", { exact: true }).click();
  await expect(page.getByLabel("Reject the next save")).not.toBeChecked();
  await save.click();
  await expect(page.getByText("That name is taken.")).toBeVisible();
  await expectNoAxeViolations(page);
  await page.goto("/#confirmations");
  await page.getByRole("button", { name: "Keep the key" }).click();
  await expect(page.getByText("Key kept").first()).toBeVisible();
  await expect(
    page
      .locator('.dinkster-confirmation[data-surface="filled"]')
      .getByRole("button", { name: "Cancel" }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "Review removal" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expectNoAxeViolations(page);
});

test("mobile keyboard navigation moves focus into the page while desktop navigation keeps its link focused", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/#controls");
  await page.getByRole("button", { name: "Toggle navigation" }).click();
  const forms = page.getByRole("link", { name: "Forms", exact: true });
  await forms.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("navigation")).toBeHidden();
  await expect(page.getByRole("main")).toBeFocused();
  await expect(
    page.getByRole("heading", { name: "Forms", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Loading selected page...", { exact: true }),
  ).toBeHidden();
  await expect(page.getByRole("main")).toBeFocused();
  await page.screenshot({
    path: "test-results/captures/mobile-navigation-page-focus.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  const controls = page.getByRole("link", {
    name: "Buttons and fields",
    exact: true,
  });
  await controls.focus();
  await page.keyboard.press("Enter");
  await expect(controls).toBeFocused();
});

test("mobile navigation selects immediately and closes; desktop selection does not change label weight", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/#controls");
  const toggle = page.getByRole("button", { name: "Toggle navigation" });
  await toggle.click();
  await expect(page.getByRole("navigation")).toBeVisible();
  const toggleBounds = (await toggle.boundingBox())!;
  const navigationBounds = (await page
    .locator(".dinkster-sidebar")
    .boundingBox())!;
  expect(navigationBounds.y - (toggleBounds.y + toggleBounds.height)).toBe(4);
  await expect(page).toHaveScreenshot("mobile-navigation.png", {
    fullPage: true,
  });
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(page.getByRole("navigation")).toBeHidden();
  await toggle.click();
  await page.getByRole("link", { name: "Confirmations", exact: true }).click();
  await page.clock.runFor(600);
  await toggle.click();
  const panel = (await page.locator(".dinkster-sidebar").boundingBox())!;
  const links = (await page.getByRole("navigation").boundingBox())!;
  expect(panel.height).toBeLessThan(links.height + 40);
  await page.getByRole("button", { name: "Review removal" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await page.getByRole("link", { name: "Forms", exact: true }).click();
  await expect(
    page.getByText("Loading selected page...", { exact: true }),
  ).toBeVisible();
  await expect(page).toHaveScreenshot("mobile-page-loading.png", {
    fullPage: true,
  });
  await page.clock.runFor(600);
  await expect(
    page.getByRole("heading", { name: "Forms", exact: true }),
  ).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("navigation")).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 900 });
  const forms = page.getByRole("link", { name: "Forms", exact: true });
  const lists = page.getByRole("link", { name: "Lists and tables" });
  await expect(forms).toHaveAttribute("aria-current", "page");
  const weight = await forms.evaluate(
    (element) => getComputedStyle(element).fontWeight,
  );
  expect(
    await lists.evaluate((element) => getComputedStyle(element).fontWeight),
  ).toBe(weight);
});

test("context menus keep aligned labels and trailing cyan checks only where an item can be checked", async ({
  page,
}) => {
  await page.goto("/#context-menus");
  await page.evaluate(() => document.fonts.ready);
  const menus = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid^="context-menu-example-"]',
      ),
    ].map((figure) => {
      const panel = figure.querySelector<HTMLElement>(
        '[data-testid="context-menu"]',
      )!;
      const inner = panel.getBoundingClientRect();
      const border = parseFloat(getComputedStyle(panel).borderLeftWidth);
      const left = inner.left + border;
      const right = inner.right - border;
      const rows = [
        ...panel.querySelectorAll<HTMLElement>(
          '[data-testid="context-menu-item"]',
        ),
      ];
      return {
        id: figure.dataset["testid"]!.replace("context-menu-example-", ""),
        starts: [
          ...new Set(
            rows.map(
              (row) =>
                row.firstElementChild!.getBoundingClientRect().left - left,
            ),
          ),
        ],
        labels: [
          ...new Set(
            rows.map(
              (row) =>
                row.querySelector(".menu-label")!.getBoundingClientRect().left -
                left,
            ),
          ),
        ],
        // Rows that end in a shortcut or a submenu arrow reach the right side.
        ends: [
          ...new Set(
            rows
              .filter((row) =>
                row.querySelector(
                  ".menu-shortcut, .menu-submenu-caret, .menu-check",
                ),
              )
              .map(
                (row) =>
                  right - row.lastElementChild!.getBoundingClientRect().right,
              ),
          ),
        ],
        checks: panel.querySelectorAll(".menu-check").length,
        // Separators line up with the content on both sides.
        separators: [
          ...new Set(
            [...panel.querySelectorAll<HTMLElement>(".menu-separator")].flatMap(
              (line) => {
                const box = line.getBoundingClientRect();
                return [box.left - left, right - box.right];
              },
            ),
          ),
        ],
      };
    }),
  );
  expect(menus).toEqual([
    {
      id: "icons",
      starts: [12],
      labels: [34],
      ends: [12],
      checks: 0,
      separators: [12],
    },
    {
      id: "no-icons",
      starts: [12],
      labels: [12],
      ends: [12],
      checks: 0,
      separators: [12],
    },
    {
      id: "mixed",
      starts: [12],
      labels: [34],
      ends: [12],
      checks: 0,
      separators: [12],
    },
    {
      id: "checkable",
      starts: [12],
      labels: [12],
      ends: [12],
      checks: 5,
      separators: [],
    },
  ]);
  const chosen = page.locator('[data-item-id="inherit"]');
  const check = chosen.locator(".dinkster-canvas-list-check");
  await expect(check).toHaveCSS("color", "rgb(50, 230, 197)");
  const checkBox = await check.boundingBox();
  const labelBox = await chosen.locator(".menu-label").boundingBox();
  expect(checkBox!.x).toBeGreaterThan(labelBox!.x + labelBox!.width);
  await expect(
    page
      .getByRole("heading", { name: "Context menus" })
      .locator("xpath=ancestor::section[1]"),
  ).toHaveScreenshot("context-menus.png");
});

test("an animated context menu keeps its scrollbar usable and its rows clear in a short pane", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/#context-menus");
  const panel = page
    .getByTestId("context-menu-example-mixed")
    .getByTestId("context-menu");
  await panel.evaluate(async (element) => {
    await Promise.all(
      element.getAnimations().map((animation) => animation.finished),
    );
    element.parentElement!.style.height = "160px";
  });
  await page.setViewportSize({ width: 1000, height: 900 });
  await panel.scrollIntoViewIfNeeded();
  const rail = panel.locator('.dinkster-scrollbar[data-axis="y"]');
  await expect(rail).toBeVisible();
  const thumb = rail.locator(".dinkster-scrollbar-thumb");
  const start = (await thumb.boundingBox())!;
  const track = (await rail.boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2, track.y + track.height, {
    steps: 5,
  });
  await page.mouse.up();
  const last = panel.locator('[data-item-id="delete"]');
  await expect(last).toBeVisible();
  const end = (await last.boundingBox())!;
  const viewport = (await panel.boundingBox())!;
  expect(end.y + end.height).toBeLessThanOrEqual(viewport.y + viewport.height);
  expect(end.x + end.width).toBeLessThanOrEqual((await rail.boundingBox())!.x);
});

test("the canvas corner bar keeps one width right-justified under the minimap, its menus open straight above it, and Run sits on its teal fill beside a neutral runs list", async ({
  page,
}) => {
  await page.goto("/#canvas-chrome");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByTestId("canvas-chrome-gallery")).toHaveAttribute(
    "data-ready",
    "true",
  );
  const corners = await page.evaluate(() =>
    Object.fromEntries(
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid^="canvas-chrome-corner-"]',
        ),
      ].map((figure) => {
        const box = (selector: string) =>
          figure.querySelector(selector)?.getBoundingClientRect();
        const bar = box(".canvas-corner-bar")!;
        const map = figure.querySelector<HTMLElement>(".minimap")!;
        const menu = box(".minimap-menu, .canvas-zoom-menu");
        return [
          figure.dataset["testid"]!.replace("canvas-chrome-corner-", ""),
          {
            barWidth: Math.round(bar.width),
            barHeight: Math.round(bar.height),
            barRightToMap:
              map.offsetParent === null
                ? null
                : Math.round(map.getBoundingClientRect().right - bar.right),
            menuGap:
              menu === undefined ? null : Math.round(bar.top - menu.bottom),
            menuRight:
              menu === undefined ? null : Math.round(bar.right - menu.right),
            mapOpacity: getComputedStyle(map).opacity,
          },
        ];
      }),
    ),
  );
  const width = corners["small"]!.barWidth;
  expect(corners).toEqual({
    small: {
      barWidth: width,
      barHeight: 36,
      barRightToMap: 0,
      menuGap: null,
      menuRight: null,
      mapOpacity: "1",
    },
    medium: {
      barWidth: width,
      barHeight: 36,
      barRightToMap: 0,
      menuGap: null,
      menuRight: null,
      mapOpacity: "1",
    },
    large: {
      barWidth: width,
      barHeight: 36,
      barRightToMap: 0,
      menuGap: null,
      menuRight: null,
      mapOpacity: "1",
    },
    hidden: {
      barWidth: width,
      barHeight: 36,
      barRightToMap: null,
      menuGap: null,
      menuRight: null,
      mapOpacity: "1",
    },
    settings: {
      barWidth: width,
      barHeight: 36,
      barRightToMap: 0,
      menuGap: 6,
      menuRight: 0,
      mapOpacity: "0.4",
    },
    quiet: {
      barWidth: width,
      barHeight: 36,
      barRightToMap: 0,
      menuGap: null,
      menuRight: null,
      mapOpacity: "1",
    },
    zoom: {
      barWidth: width,
      barHeight: 36,
      barRightToMap: 0,
      menuGap: 6,
      menuRight: 0,
      mapOpacity: "0.4",
    },
  });
  const outlines = await page.evaluate(() => {
    const style = (selector: string) =>
      getComputedStyle(document.querySelector(selector)!);
    const run = (id: string) => ({
      runBackground: style(
        `[data-testid="canvas-chrome-run-${id}"] [data-testid="queue-button"]`,
      ).backgroundColor,
      listBackground: style(
        `[data-testid="canvas-chrome-run-${id}"] [data-testid="workflow-queue-toggle"]`,
      ).backgroundColor,
      runColor: style(
        `[data-testid="canvas-chrome-run-${id}"] [data-testid="queue-button"]`,
      ).color,
      listColor: style(
        `[data-testid="canvas-chrome-run-${id}"] [data-testid="workflow-queue-toggle"]`,
      ).color,
    });
    return {
      bar: style(
        '[data-testid="canvas-chrome-corner-small"] .canvas-corner-bar',
      ).borderTopColor,
      menu: style('[data-testid="canvas-chrome-corner-settings"] .minimap-menu')
        .borderTopColor,
      minimapBackground: style(
        '[data-testid="canvas-chrome-corner-settings"] [data-testid="minimap-settings"]',
      ).backgroundColor,
      minimapGroupBackground: style(
        '[data-testid="canvas-chrome-corner-settings"] .canvas-corner-split',
      ).backgroundColor,
      zoomBackground: style(
        '[data-testid="canvas-chrome-corner-zoom"] [data-testid="canvas-zoom-level"]',
      ).backgroundColor,
      ready: run("ready"),
      off: run("off"),
    };
  });
  expect(outlines.minimapBackground).toBe("rgba(0, 0, 0, 0)");
  expect(outlines.minimapGroupBackground).not.toBe(outlines.minimapBackground);
  expect(outlines.zoomBackground).toBe(outlines.minimapGroupBackground);
  expect(outlines.menu).toBe(outlines.bar);
  // Run is the add look on the opaque accent fill, which it keeps when dimmed; the list beside it is the neutral button whether Run is on or off.
  expect(outlines.ready.runBackground).toBe("rgb(25, 60, 56)");
  expect(outlines.ready.runColor).toBe("rgb(50, 230, 197)");
  expect(outlines.ready.listBackground).not.toBe(outlines.ready.runBackground);
  expect(outlines.ready.listColor).not.toBe(outlines.ready.runColor);
  expect(outlines.off.runBackground).toBe(outlines.ready.runBackground);
  expect(outlines.off.listBackground).toBe(outlines.ready.listBackground);
  expect(
    Math.round(
      (await page
        .getByTestId("canvas-chrome-run-off")
        .locator(".workflow-queue-buttons")
        .boundingBox())!.height,
    ),
  ).toBe(36);
  await expect(
    page
      .getByRole("heading", { name: "Canvas corner, view bar and Run" })
      .locator("xpath=ancestor::section[1]"),
  ).toHaveScreenshot("canvas-chrome.png");

  const zoomCell = page.getByTestId("canvas-chrome-corner-zoom");
  const zoomMenu = zoomCell.getByTestId("canvas-zoom-menu");
  await zoomMenu.getByRole("button", { name: "Zoom in" }).click();
  await expect(zoomMenu).toBeVisible();
  await expect(zoomCell.getByTestId("canvas-zoom-level")).toHaveText("45%");
  await zoomMenu.getByRole("button", { name: "Zoom: 45%" }).click();
  await expect(zoomCell.getByTestId("canvas-zoom-input")).toBeFocused();
  await expect(zoomCell.getByTestId("canvas-zoom-input")).toHaveValue("45");
  await page.keyboard.press("Escape");
  await expect(zoomCell.getByTestId("canvas-zoom-menu")).toBeHidden();
  const settingsCell = page.getByTestId("canvas-chrome-corner-settings");
  await page
    .getByRole("heading", { name: "Canvas corner, view bar and Run" })
    .click();
  await expect(settingsCell.locator(".minimap-menu")).toBeHidden();
  await page
    .getByTestId("canvas-chrome-corner-small")
    .getByTestId("minimap-settings")
    .click();
  await expect(
    page
      .getByTestId("canvas-chrome-corner-small")
      .getByTestId("minimap-toggle-nodes"),
  ).toBeInViewport();
  await page
    .getByTestId("canvas-chrome-corner-small")
    .getByTestId("minimap-toggle-nodes")
    .click();
  await expect(
    page
      .getByTestId("canvas-chrome-corner-small")
      .getByTestId("minimap-toggle-nodes"),
  ).toHaveAttribute("aria-checked", "false");

  await page.setViewportSize({ width: 390, height: 900 });
  const figure = page.getByTestId("canvas-chrome-run-off");
  await figure.scrollIntoViewIfNeeded();
  const rail = page
    .locator(
      '[data-testid="canvas-chrome-run-off"] ~ .dinkster-scrollbar[data-axis="x"]',
    )
    .first();
  await expect(rail).toBeVisible();
  const caption = (await figure.locator("figcaption").boundingBox())!;
  expect(caption.y + caption.height).toBeLessThanOrEqual(
    (await rail.boundingBox())!.y,
  );
});

test("product resize handles retain content, axes and CSS limits with pointer and keyboard", async ({
  page,
}) => {
  await page.goto("/#resize");
  const notes = page.getByRole("textbox", { name: "Notes", exact: true });
  const vertical = page.getByRole("button", {
    name: "Resize notes",
    exact: true,
  });
  await notes.fill("Keep this edited paragraph while resizing.");
  const width = await notes.evaluate((element) => element.clientWidth);
  await vertical.focus();
  await page.keyboard.press("ArrowLeft");
  expect(await notes.evaluate((element) => element.clientWidth)).toBe(width);
  await page.keyboard.press("ArrowDown");
  await expect(notes).toHaveCSS("height", "176px");
  for (let index = 0; index < 10; index++)
    await page.keyboard.press("ArrowDown");
  await expect(notes).toHaveCSS("height", "288px");
  await page.keyboard.press("ArrowUp");
  await expect(notes).toHaveCSS("height", "272px");
  await expect(notes).toHaveValue("Keep this edited paragraph while resizing.");

  const edge = (await vertical.boundingBox())!;
  await page.mouse.move(edge.x + 2, edge.y + edge.height / 2);
  await expect(vertical).toHaveCSS("cursor", "ns-resize");
  await page.mouse.down();
  await page.mouse.move(edge.x + 2, edge.y + edge.height / 2 - 32);
  await page.mouse.up();
  await expect(notes).toHaveCSS("height", "240px");
  expect(await notes.evaluate((element) => element.clientWidth)).toBe(width);
  await expect(notes).toHaveValue("Keep this edited paragraph while resizing.");

  const handle = page.getByRole("button", {
    name: "Resize panel",
    exact: true,
  });
  const panel = page.locator('[data-example="panel"]');
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 38,
    box.y + box.height / 2 + 50,
  );
  await page.mouse.up();
  await expect(panel).toHaveCSS("width", "358px");
  await expect(panel).toHaveCSS("height", "210px");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowDown");
  await expect(panel).toHaveCSS("width", "342px");
  await expect(panel).toHaveCSS("height", "226px");
  await expect(
    page.getByRole("button", { name: "Resize unavailable panel" }),
  ).toHaveCount(0);
});

test("names in messages show what they name by look: a bold node, an input dot before, an output dot after, an icon", async ({
  page,
}) => {
  await page.goto("/?theme=dark#message-names");
  const names = page.getByTestId("message-names");
  const chips = names.locator("p").first().getByTestId("name-chip");
  await expect(names.locator("p").first().getByTestId("node-name")).toHaveCSS(
    "font-weight",
    "700",
  );
  const order = await chips.evaluateAll((nodes) =>
    nodes.map((node) =>
      [...node.children]
        .map((child) =>
          child.classList.contains("dinkster-name-chip-text")
            ? "name"
            : (child.getAttribute("data-shape") ??
              (child.classList.contains("dinkster-name-chip-icon")
                ? "icon"
                : "?")),
        )
        .join(" "),
    ),
  );
  expect(order).toEqual([
    "circle name",
    "name circle",
    "diamond name",
    "circle name",
    "icon name",
    "icon name",
  ]);
  const dots = chips.locator(".dinkster-name-chip-dot :is(circle, path)");
  // A typed pin keeps its type's colour; an untyped one stays neutral.
  await expect(dots.nth(0)).not.toHaveAttribute("fill", "currentColor");
  await expect(dots.nth(3)).toHaveAttribute("fill", "currentColor");
  await expect(names).toHaveScreenshot("message-names-dark.png");
  await expectNoAxeViolations(page);
});

test("a cancelled number save cannot replace the reverted value when it finishes", async ({
  page,
}) => {
  await page.goto("/#controls");
  const section = page.getByRole("region", {
    name: "Number fields",
    exact: true,
  });
  const field = section.getByRole("spinbutton", {
    name: "Amount to save",
    exact: true,
  });
  const finish = section.getByRole("button", {
    name: "Finish save",
    exact: true,
  });
  await expect(field).toHaveValue("4");
  await field.fill("9");
  await field.press("Enter");
  await expect(field).toHaveAttribute("aria-busy", "true");
  await field.press("Escape");
  await expect(field).toHaveValue("4");
  await expect(field).toHaveAttribute("aria-busy", "false");
  await finish.click();
  await expect(finish).toBeDisabled();
  await expect(field).toHaveValue("4");
  await field.fill("13");
  await field.press("Enter");
  await expect(field).toHaveAttribute("aria-busy", "true");
  await finish.click();
  await expect(finish).toBeDisabled();
  await expect(field).toHaveValue("13");
});
