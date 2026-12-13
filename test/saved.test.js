import { describe, it, beforeEach } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import fs from "node:fs";
import path from "node:path";

const htmlContent = fs.readFileSync(path.join(process.cwd(), "extension", "saved.html"), "utf-8");
// saved.js and its imports are ES modules; run them as one classic script.
const jsContent = ["config.js", "availability.js", "saved.js"]
  .map((name) =>
    fs
      .readFileSync(path.join(process.cwd(), "extension", name), "utf-8")
      .replace(/import .*?;/, "")
      .replace(/export /g, "")
  )
  .join("\n");

describe("saved.js", () => {
  let dom;
  let window;
  let document;
  let storedSavedCats;

  let fetchCalls; // id batches sent to /api/validate-cats
  let respond;

  function mountWith(savedCats, { online = true } = {}) {
    fetchCalls = [];
    storedSavedCats = savedCats;
    dom = new JSDOM(htmlContent, { runScripts: "dangerously" });
    window = dom.window;
    document = window.document;

    window.chrome = {
      storage: {
        local: {
          get: async () => ({ savedCats: storedSavedCats }),
          set: async (val) => {
            storedSavedCats = val.savedCats;
          }
        }
      },
      runtime: { getURL: (path) => `chrome-extension://id/${path}` },
      tabs: {
        query: (_query, cb) => cb([]),
        create: (opts, cb) => {
          if (cb) cb();
        },
        remove: (_id) => {}
      }
    };
    window.close = () => {};
    window.console.error = () => {};
    Object.defineProperty(window.navigator, "onLine", { value: online, configurable: true });
    window.fetch = async (url, options) => {
      assert.ok(url.endsWith("/api/validate-cats"), url);
      const { ids } = JSON.parse(options.body);
      fetchCalls.push(ids);
      return respond(ids);
    };

    const scriptEl = document.createElement("script");
    scriptEl.textContent = jsContent;
    document.body.appendChild(scriptEl);
  }

  const available = (ids) => async () => ({ ok: true, json: async () => ({ availableIds: ids }) });

  beforeEach(() => {
    respond = available([]);
    mountWith([]);
  });

  it("shows the empty-state message and no items when nothing is saved", async () => {
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(document.getElementById("saved-empty").hidden, false);
    assert.equal(document.querySelectorAll(".saved-item").length, 0);
  });

  it("renders a saved cat with photo, meta, and remove button, and hides the empty state", async () => {
    mountWith([
      {
        id: "cat-1",
        name: "Milo",
        breed: "Tabby",
        age: "Adult",
        sex: "Male",
        adoptionFee: "$50",
        imageUrl: "https://image.org/cat.jpg",
        rescueName: "Second Chance Rescue",
        rescueUrl: "https://rescue.org",
        profileUrl: "https://rescue.org/animals/milo",
        savedAt: new Date().toISOString()
      }
    ]);
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(document.getElementById("saved-empty").hidden, true);
    const item = document.querySelector(".saved-item");
    assert.ok(item);
    assert.equal(item.querySelector(".saved-item-photo").src, "https://image.org/cat.jpg");
    assert.equal(item.querySelector(".saved-item-name").textContent, "Milo");
    assert.equal(item.querySelector(".saved-item-meta").textContent, "Tabby · Adult · Male · $50");
    assert.ok(item.querySelector(".saved-item-remove"));
  });

  describe("lightbox (larger photo on click)", () => {
    beforeEach(async () => {
      mountWith([
        {
          id: "cat-1",
          name: "Milo",
          imageUrl: "https://image.org/cat.jpg",
          originalImageUrl: "https://image.org/cat-original.jpg",
          savedAt: new Date().toISOString()
        }
      ]);
      await new Promise((r) => setTimeout(r, 10));
    });

    it("opens the original-resolution photo in an overlay on click", () => {
      document.querySelector(".saved-item-photo-btn").dispatchEvent(new window.Event("click"));

      const overlay = document.querySelector(".lightbox-overlay");
      assert.ok(overlay);
      assert.equal(
        overlay.querySelector(".lightbox-img").src,
        "https://image.org/cat-original.jpg"
      );
    });

    it("falls back to imageUrl when originalImageUrl is missing", async () => {
      mountWith([
        {
          id: "cat-2",
          name: "Biscuit",
          imageUrl: "https://image.org/biscuit.jpg",
          savedAt: new Date().toISOString()
        }
      ]);
      await new Promise((r) => setTimeout(r, 10));

      document.querySelector(".saved-item-photo-btn").dispatchEvent(new window.Event("click"));

      assert.equal(document.querySelector(".lightbox-img").src, "https://image.org/biscuit.jpg");
    });

    it("closes when the close button is clicked", () => {
      document.querySelector(".saved-item-photo-btn").dispatchEvent(new window.Event("click"));
      document.querySelector(".lightbox-close").dispatchEvent(new window.Event("click"));

      assert.equal(document.querySelector(".lightbox-overlay"), null);
    });

    it("closes when clicking outside the image (the overlay backdrop)", () => {
      document.querySelector(".saved-item-photo-btn").dispatchEvent(new window.Event("click"));
      const overlay = document.querySelector(".lightbox-overlay");
      overlay.dispatchEvent(new window.Event("click"));

      assert.equal(document.querySelector(".lightbox-overlay"), null);
    });

    it("does not close when clicking the image itself", () => {
      document.querySelector(".saved-item-photo-btn").dispatchEvent(new window.Event("click"));
      const img = document.querySelector(".lightbox-img");
      const event = new window.Event("click", { bubbles: true });
      img.dispatchEvent(event);

      assert.ok(document.querySelector(".lightbox-overlay"), "overlay should still be open");
    });

    it("closes on Escape", () => {
      document.querySelector(".saved-item-photo-btn").dispatchEvent(new window.Event("click"));
      document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));

      assert.equal(document.querySelector(".lightbox-overlay"), null);
    });
  });

  it("shows only one link when rescueUrl and profileUrl match (issue #51 parity)", async () => {
    mountWith([
      {
        id: "cat-1",
        name: "Milo",
        imageUrl: "https://image.org/cat.jpg",
        rescueName: "Second Chance Rescue",
        rescueUrl: "https://rescue.org",
        profileUrl: "https://rescue.org",
        savedAt: new Date().toISOString()
      }
    ]);
    await new Promise((r) => setTimeout(r, 10));

    const links = document.querySelectorAll(".saved-item-links a");
    assert.equal(links.length, 1, "should collapse to a single link when both URLs match");
    assert.equal(links[0].textContent, "View profile");
  });

  it("shows both links when rescueUrl and profileUrl differ", async () => {
    mountWith([
      {
        id: "cat-1",
        name: "Milo",
        imageUrl: "https://image.org/cat.jpg",
        rescueName: "Second Chance Rescue",
        rescueUrl: "https://rescue.org",
        profileUrl: "https://rescue.rescuegroups.org/animals/detail?AnimalID=1",
        savedAt: new Date().toISOString()
      }
    ]);
    await new Promise((r) => setTimeout(r, 10));

    const links = document.querySelectorAll(".saved-item-links a");
    assert.equal(links.length, 2);
    assert.equal(links[0].textContent, "Second Chance Rescue");
    assert.equal(links[1].textContent, "View profile");
  });

  it("sorts saved cats most-recently-saved first", async () => {
    mountWith([
      {
        id: "old",
        name: "Older",
        imageUrl: "https://image.org/a.jpg",
        savedAt: new Date(Date.now() - 100000).toISOString()
      },
      {
        id: "new",
        name: "Newer",
        imageUrl: "https://image.org/b.jpg",
        savedAt: new Date().toISOString()
      }
    ]);
    await new Promise((r) => setTimeout(r, 10));

    const names = [...document.querySelectorAll(".saved-item-name")].map((el) => el.textContent);
    assert.deepEqual(names, ["Newer", "Older"]);
  });

  it("removes a saved cat from storage and re-renders when Remove is clicked", async () => {
    mountWith([
      {
        id: "cat-1",
        name: "Milo",
        imageUrl: "https://image.org/cat.jpg",
        savedAt: new Date().toISOString()
      }
    ]);
    await new Promise((r) => setTimeout(r, 10));

    document.querySelector(".saved-item-remove").dispatchEvent(new window.Event("click"));
    await new Promise((r) => setTimeout(r, 10));

    assert.deepEqual(storedSavedCats, []);
    assert.equal(document.querySelectorAll(".saved-item").length, 0);
    assert.equal(document.getElementById("saved-empty").hidden, false);
  });

  describe("availability check", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const tick = () => new Promise((r) => setTimeout(r, 10));
    const cat = (id, { ageDays = 4, ...rest } = {}) => ({
      id,
      name: `Cat${id}`,
      imageUrl: `https://image.org/${id}.jpg`,
      rescueName: "Second Chance Rescue",
      rescueUrl: "https://rescue.org",
      profileUrl: `https://rescue.org/${id}`,
      savedAt: new Date(Date.now() - ageDays * DAY).toISOString(),
      ...rest
    });
    const itemFor = (id) =>
      [...document.querySelectorAll(".saved-item")].find(
        (el) => el.querySelector(".saved-item-name").textContent === `Cat${id}`
      );

    it("marks a missing listing, removes its links, and leaves an available one linked", async () => {
      respond = available(["1"]);
      mountWith([cat("1"), cat("2")]);
      await tick();

      assert.deepEqual(fetchCalls, [["1", "2"]]);
      assert.equal(itemFor("1").querySelectorAll("a").length, 2);
      assert.equal(itemFor("2").querySelectorAll("a").length, 0);
      assert.equal(
        itemFor("2").querySelector(".saved-item-unlisted").textContent,
        "Second Chance Rescue · No longer listed"
      );
      assert.ok(itemFor("2").querySelector(".saved-item-remove"), "the cat stays on the list");
      assert.deepEqual(
        storedSavedCats.map((c) => c.unlisted),
        [false, true]
      );
    });

    it("restores the links when a listing comes back", async () => {
      respond = available(["1"]);
      mountWith([cat("1", { unlisted: true, checkedAt: Date.now() - 4 * DAY })]);
      await tick();

      assert.equal(itemFor("1").querySelectorAll("a").length, 2);
      assert.equal(storedSavedCats[0].unlisted, false);
    });

    it("only asks about cats not saved or checked in the last 3 days", async () => {
      respond = available(["3"]);
      mountWith([
        cat("1", { ageDays: 2 }),
        cat("2", { ageDays: 30, checkedAt: Date.now() - 2 * DAY }),
        cat("3", { ageDays: 30, checkedAt: Date.now() - 3 * DAY - 1000 })
      ]);
      await tick();

      assert.deepEqual(fetchCalls, [["3"]]);
    });

    it("makes no request when nothing is due, and still shows an earlier unlisted mark", async () => {
      mountWith([cat("1", { ageDays: 30, unlisted: true, checkedAt: Date.now() })]);
      await tick();

      assert.equal(fetchCalls.length, 0);
      assert.ok(itemFor("1").querySelector(".saved-item-unlisted"));
    });

    it("batches more than 100 due cats", async () => {
      mountWith(Array.from({ length: 150 }, (_, i) => cat(String(i + 1))));
      await tick();

      assert.deepEqual(
        fetchCalls.map((ids) => ids.length),
        [100, 50]
      );
    });

    for (const [label, failure] of [
      ["an HTTP error", async () => ({ ok: false, json: async () => ({ error: "down" }) })],
      ["a malformed response", async () => ({ ok: true, json: async () => ({}) })],
      [
        "a network error",
        async () => {
          throw new TypeError("Failed to fetch");
        }
      ]
    ]) {
      it(`leaves the list and storage untouched on ${label}`, async () => {
        respond = failure;
        const saved = [cat("1")];
        mountWith(saved);
        await tick();

        assert.equal(fetchCalls.length, 1);
        assert.strictEqual(storedSavedCats, saved);
        assert.equal(itemFor("1").querySelectorAll("a").length, 2);
      });
    }

    it("skips the check while offline", async () => {
      mountWith([cat("1")], { online: false });
      await tick();

      assert.equal(fetchCalls.length, 0);
    });

    it("does not bring back a cat removed while the check was running", async () => {
      let release;
      respond = () =>
        new Promise((resolve) => {
          release = resolve;
        });
      mountWith([cat("1"), cat("2")]);
      await tick();

      itemFor("1").querySelector(".saved-item-remove").dispatchEvent(new window.Event("click"));
      await tick();
      release({ ok: true, json: async () => ({ availableIds: ["1", "2"] }) });
      await tick();

      assert.deepEqual(
        storedSavedCats.map((c) => c.id),
        ["2"]
      );
    });
  });

  it("replaces the active tab with newtab.html when back-to-tabby is clicked", async () => {
    await new Promise((r) => setTimeout(r, 10));
    let createArgs;
    let removedTabId;
    window.chrome.tabs.query = (_query, cb) => cb([{ id: 7 }]);
    window.chrome.tabs.create = (opts, cb) => {
      createArgs = opts;
      if (cb) cb();
    };
    window.chrome.tabs.remove = (id) => {
      removedTabId = id;
    };

    document.getElementById("back-to-tabby").dispatchEvent(new window.Event("click"));

    assert.deepEqual(createArgs, {
      url: "chrome-extension://id/extension/newtab.html",
      active: true
    });
    assert.equal(removedTabId, 7);
  });

  it("falls back to window.close() when there is no active tab to replace", async () => {
    await new Promise((r) => setTimeout(r, 10));
    window.chrome.tabs.query = (_query, cb) => cb([]);
    let closeCalled = false;
    window.close = () => {
      closeCalled = true;
    };

    document.getElementById("back-to-tabby").dispatchEvent(new window.Event("click"));

    assert.ok(closeCalled);
  });
});
