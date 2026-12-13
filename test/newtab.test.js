import { describe, it, beforeEach } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import fs from "node:fs";
import path from "node:path";

const htmlContent = fs.readFileSync(path.join(process.cwd(), "extension", "newtab.html"), "utf-8");
const jsContent = fs.readFileSync(path.join(process.cwd(), "extension", "newtab.js"), "utf-8");
const errorMsgsContent = fs
  .readFileSync(path.join(process.cwd(), "extension", "error-messages.js"), "utf-8")
  .replace(/export function/g, "function");
const configContent = fs
  .readFileSync(path.join(process.cwd(), "extension", "config.js"), "utf-8")
  .replace("export const", "const");
const locationContent = fs
  .readFileSync(path.join(process.cwd(), "extension", "location.js"), "utf-8")
  .replace("export async function", "async function");

const availabilityContent = fs
  .readFileSync(path.join(process.cwd(), "extension", "availability.js"), "utf-8")
  .replace(/import .*?;/, "")
  .replace(/export /g, "");

function inlineScript(source) {
  return source
    .replace(
      /import \{ classifyRefreshError, isInvalidZipError \} from "\.\/error-messages\.js";/,
      errorMsgsContent
    )
    .replace(/import \{ BACKEND_URL \} from "\.\/config\.js";/, configContent)
    .replace(/import \{ locationFromBrowser \} from "\.\/location\.js";/, locationContent)
    .replace(
      /import \{ AVAILABILITY_MAX_AGE_MS, fetchAvailableIds \} from "\.\/availability\.js";/,
      () => availabilityContent
    );
}

describe("newtab.js DOM manipulation", () => {
  let dom;
  let window;
  let document;

  beforeEach(() => {
    dom = new JSDOM(htmlContent, { runScripts: "dangerously" });
    window = dom.window;
    document = window.document;

    // Mock chrome APIs
    window.chrome = {
      storage: {
        local: {
          get: async () => ({}),
          set: async () => ({})
        }
      },
      runtime: {
        openOptionsPage: () => {},
        getURL: (path) => `chrome-extension://fake-id/${path}`
      },
      tabs: {
        query: (_query, callback) => callback([{ id: 1 }]),
        update: () => {}
      }
    };

    // Inject the js
    const scriptEl = document.createElement("script");
    scriptEl.textContent = inlineScript(jsContent);
    document.body.appendChild(scriptEl);
  });

  it("showNotice creates safe DOM elements without innerHTML", () => {
    // Call showNotice on the window context
    window.showNotice("Hello World", { links: [{ text: "Click Me", action: "open-settings" }] });

    const notice = document.getElementById("notice");
    assert.equal(notice.childNodes.length, 1);
    const body = notice.childNodes[0];
    assert.equal(body.className, "notice-body");
    assert.equal(body.childNodes.length, 2);

    const textNode = body.childNodes[0];
    assert.equal(textNode.nodeType, 3); // TEXT_NODE
    assert.equal(textNode.textContent, "Hello World ");

    const button = body.childNodes[1];
    assert.equal(button.tagName, "BUTTON");
    assert.equal(button.textContent, "Click Me");
    assert.equal(button.className, "notice-link");
    assert.equal(button.dataset.action, "open-settings");

    // Attempt an XSS
    window.showNotice("<img src=x onerror=alert(1)>", {
      links: [{ text: "<script>alert(2)</script>", action: '">XSS' }]
    });
    const body2 = notice.childNodes[0];
    assert.equal(body2.childNodes[0].textContent, "<img src=x onerror=alert(1)> ");
    assert.equal(body2.childNodes[1].textContent, "<script>alert(2)</script>");
    assert.equal(body2.childNodes[1].dataset.action, '">XSS');

    // Ensure no HTML elements were created by accident
    assert.equal(notice.querySelector("img"), null);
    assert.equal(notice.querySelector("script"), null);
  });

  it("showNotice splices multiple links inline via {token} placeholders", () => {
    window.showNotice("Try a different {zip} or {explore}.", {
      links: [
        { token: "zip", text: "zip code", action: "open-settings" },
        { token: "explore", text: "explore another city", action: "start-explore" }
      ],
      type: "error"
    });

    const notice = document.getElementById("notice");
    const body = notice.querySelector(".notice-body");
    const links = body.querySelectorAll(".notice-link");
    assert.equal(links.length, 2);
    assert.equal(links[0].textContent, "zip code");
    assert.equal(links[0].dataset.action, "open-settings");
    assert.equal(links[1].textContent, "explore another city");
    assert.equal(links[1].dataset.action, "start-explore");
    // The full sentence -- including the surrounding words -- must survive
    // as one continuous run of text with the links spliced in place, not
    // just the two link labels floating with the rest of the text dropped.
    assert.equal(body.textContent, "Try a different zip code or explore another city.");
  });

  it("renderCard creates safe DOM elements without innerHTML", () => {
    const cardData = {
      name: "<script>alert('name')</script>",
      breed: "Tabby",
      age: "Adult",
      sex: "Male",
      distanceMiles: 5.5,
      updatedAt: new Date().toISOString(),
      rescueName: "<img src=x onerror=alert('rescue')>",
      rescueUrl: "https://rescue.org",
      profileUrl: "https://profile.org",
      imageUrl: "https://image.org/cat.jpg",
      isAdoptionPending: true,
      isSpecialNeeds: true,
      isNew: true,
      isSenior: true,
      adoptionFee: "$50"
    };

    window.renderCard(cardData, { stale: false });

    const card = document.getElementById("card");
    const h1 = card.querySelector("h1");
    assert.equal(h1.textContent, "<script>alert('name')</script>");

    const rescueP = card.querySelector(".rescue");
    const rescueA = rescueP.querySelector("a");
    assert.equal(rescueA.textContent, "<img src=x onerror=alert('rescue')>");

    // Ensure scripts and images weren't actually injected as HTML
    assert.equal(card.querySelectorAll("script").length, 0);
    // There should be exactly 1 image (the main cat photo)
    assert.equal(card.querySelectorAll("img").length, 1);

    const chips = card.querySelectorAll(".chip");
    assert.equal(chips.length, 2, "adoption fee is its own line now, not a chip");
    assert.equal(chips[0].textContent, "Adoption pending");
    assert.ok(chips[0].classList.contains("pending"));
    assert.equal(chips[1].textContent, "Special needs");
    assert.ok(chips[1].classList.contains("special-needs"));

    const fee = card.querySelector(".fee");
    assert.equal(fee.textContent, "$50");

    const badges = card.querySelectorAll(".badge");
    assert.equal(badges.length, 2);
    assert.equal(badges[0].textContent, "New");
    assert.ok(badges[0].classList.contains("new"));
    assert.equal(badges[1].textContent, "Senior");
    assert.ok(badges[1].classList.contains("senior"));
    assert.ok(
      card.querySelector(".photo-frame").contains(badges[0]),
      "badges must overlay the photo frame, not the content section"
    );
  });

  it("renderCard omits the badges container entirely when neither isNew nor isSenior is set", () => {
    window.renderCard({ name: "Milo", imageUrl: "https://image.org/cat.jpg" }, { stale: false });
    const card = document.getElementById("card");
    assert.equal(card.querySelectorAll(".badge").length, 0);
    assert.equal(card.querySelectorAll(".badges").length, 0);
  });

  describe("rescue/profile link redundancy (issue #51)", () => {
    it("drops the rescue-name link and keeps only View profile when both URLs match", () => {
      window.renderCard({
        name: "Milo",
        rescueName: "Second Chance Rescue",
        rescueUrl: "https://rescue.org",
        profileUrl: "https://rescue.org",
        imageUrl: "https://image.org/cat.jpg"
      });
      const card = document.getElementById("card");
      const rescueP = card.querySelector(".rescue");
      assert.equal(rescueP.querySelector("a"), null, "rescue name should render as plain text");
      assert.equal(rescueP.textContent, "Second Chance Rescue");
      const profileA = card.querySelector(".profile");
      assert.ok(profileA, "View profile button should still render");
      assert.equal(profileA.href, "https://rescue.org/");
    });

    it("drops the rescue-name link when profileUrl is missing and rescueUrl falls back to it (both empty)", () => {
      window.renderCard({
        name: "Milo",
        rescueName: "Second Chance Rescue",
        rescueUrl: null,
        profileUrl: "https://rescue.org",
        imageUrl: "https://image.org/cat.jpg"
      });
      const card = document.getElementById("card");
      const rescueP = card.querySelector(".rescue");
      assert.equal(
        rescueP.querySelector("a"),
        null,
        "rescueUrl falling back to profileUrl makes them identical -- no separate link"
      );
      const profileA = card.querySelector(".profile");
      assert.ok(profileA);
      assert.equal(profileA.href, "https://rescue.org/");
    });

    it("shows both links when rescueUrl and profileUrl genuinely differ", () => {
      window.renderCard({
        name: "Milo",
        rescueName: "Second Chance Rescue",
        rescueUrl: "https://rescue.org",
        profileUrl: "https://rescue.rescuegroups.org/animals/detail?AnimalID=123",
        imageUrl: "https://image.org/cat.jpg"
      });
      const card = document.getElementById("card");
      const rescueA = card.querySelector(".rescue a");
      assert.ok(rescueA, "rescue name should still link when the URLs differ");
      assert.equal(rescueA.href, "https://rescue.org/");
      const profileA = card.querySelector(".profile");
      assert.ok(profileA);
      assert.equal(profileA.href, "https://rescue.rescuegroups.org/animals/detail?AnimalID=123");
    });

    it("shows the rescue-name link on its own when there is no profileUrl at all", () => {
      window.renderCard({
        name: "Milo",
        rescueName: "Second Chance Rescue",
        rescueUrl: "https://rescue.org",
        profileUrl: null,
        imageUrl: "https://image.org/cat.jpg"
      });
      const card = document.getElementById("card");
      const rescueA = card.querySelector(".rescue a");
      assert.ok(rescueA);
      assert.equal(
        card.querySelector(".profile"),
        null,
        "no View profile button without a profileUrl"
      );
    });
  });

  describe("photo load failure (issues #69, #79)", () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
    const failPhoto = async () => {
      document.querySelector(".photo").dispatchEvent(new window.Event("error"));
      await tick();
    };
    const shownName = () => document.querySelector("#card h1").textContent;
    const catPool = (n) =>
      Array.from({ length: n }, (_, i) => ({
        id: `c${i}`,
        name: `Cat${i}`,
        imageUrl: `https://image.org/${i}.jpg`
      }));

    beforeEach(() => {
      Object.defineProperty(window.navigator, "onLine", { value: true, configurable: true });
    });

    it('shows the generic "photo unavailable" notice when the image fails and there is no other card to show', async () => {
      window.renderCard({ name: "Milo", imageUrl: "https://image.org/cat.jpg" });

      await failPhoto();

      assert.ok(document.getElementById("notice").textContent.includes("no longer available"));
    });

    it("shows an offline-specific notice when the image fails to load while offline", async () => {
      Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
      window.renderCard({ name: "Milo", imageUrl: "https://image.org/cat.jpg" });

      await failPhoto();

      const noticeText = document.getElementById("notice").textContent;
      assert.ok(
        noticeText.includes("offline"),
        `expected an offline-specific notice, got: ${noticeText}`
      );
      assert.ok(
        !noticeText.includes("no longer available"),
        "should not show the generic missing-photo message while offline"
      );
    });

    it("does not skip ahead through the pool while offline", async () => {
      const cards = catPool(3);
      let poolRead = false;
      window.chrome.storage.local.get = async (keys) => {
        if (keys.includes("feedCache")) poolRead = true;
        return { feedCache: { cards, seenIds: ["c0"], location: { postalcode: "12345" } } };
      };
      Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
      window.renderCard(cards[0]);

      await failPhoto();

      assert.equal(poolRead, false, "offline failures should not touch the pool");
      assert.equal(shownName(), "Cat0");
    });

    it("moves on to another unseen card, and marks it seen, when a photo fails", async () => {
      const cards = catPool(3);
      let savedCache;
      window.chrome.storage.local.get = async () => ({
        feedCache: {
          cards,
          seenIds: ["c0"],
          location: { postalcode: "12345" },
          page: 2,
          fetchedAt: 123
        }
      });
      window.chrome.storage.local.set = async (val) => {
        if (val.feedCache) savedCache = val.feedCache;
      };
      window.renderCard(cards[0], { locationLabel: "from 12345" });

      await failPhoto();

      assert.ok(
        ["Cat1", "Cat2"].includes(shownName()),
        `expected an unseen replacement, got ${shownName()}`
      );
      assert.equal(
        document.getElementById("notice").textContent,
        "",
        "a successful skip should not show the notice"
      );
      assert.equal(savedCache.seenIds.length, 2);
      assert.ok(savedCache.seenIds.includes("c0"));
      assert.equal(savedCache.page, 2, "only seenIds should change");
      assert.equal(savedCache.fetchedAt, 123);
      assert.equal(savedCache.cards.length, 3, "the failed card is not evicted, just already-seen");
    });

    it("keeps the distance basis label on the replacement card", async () => {
      const cards = [
        { id: "a", name: "A", imageUrl: "https://image.org/a.jpg", distanceMiles: 1 },
        { id: "b", name: "B", imageUrl: "https://image.org/b.jpg", distanceMiles: 2 }
      ];
      window.chrome.storage.local.get = async () => ({ feedCache: { cards, seenIds: ["a"] } });
      window.renderCard(cards[0], { locationLabel: "from 97703" });

      await failPhoto();

      assert.equal(shownName(), "B");
      assert.equal(document.querySelector(".distance").textContent, "2.0 mi away from 97703");
    });

    it("shows the notice instead of recycling a seen card when nothing unseen is left", async () => {
      const cards = catPool(2);
      window.chrome.storage.local.get = async () => ({
        feedCache: { cards, seenIds: ["c0", "c1"] }
      });
      window.renderCard(cards[0]);

      await failPhoto();

      assert.equal(shownName(), "Cat0");
      assert.ok(document.getElementById("notice").textContent.includes("no longer available"));
    });

    it("gives up with the notice after three consecutive broken photos", async () => {
      const cards = catPool(8);
      let seenIds = ["c0"];
      window.chrome.storage.local.get = async () => ({ feedCache: { cards, seenIds } });
      window.chrome.storage.local.set = async (val) => {
        if (val.feedCache) seenIds = val.feedCache.seenIds;
      };
      window.renderCard(cards[0]);

      for (let i = 0; i < 3; i++) {
        await failPhoto();
        assert.equal(
          document.getElementById("notice").textContent,
          "",
          `skip ${i + 1} should be silent`
        );
      }
      assert.equal(seenIds.length, 4, "original + three replacements shown");

      await failPhoto(); // the fourth broken photo in a row

      assert.ok(document.getElementById("notice").textContent.includes("no longer available"));
      assert.equal(seenIds.length, 4, "no fifth card should have been tried");
    });

    it("does not act on a stale photo whose card has already been replaced", async () => {
      const cards = catPool(3);
      let setCalls = 0;
      window.chrome.storage.local.get = async () => ({ feedCache: { cards, seenIds: ["c0"] } });
      window.chrome.storage.local.set = async () => {
        setCalls++;
      };
      window.renderCard(cards[0]);
      const staleImg = document.querySelector(".photo");
      window.renderCard(cards[1]); // e.g. a refresh landed first

      staleImg.dispatchEvent(new window.Event("error"));
      await tick();

      assert.equal(shownName(), "Cat1");
      assert.equal(setCalls, 0);
      assert.equal(document.getElementById("notice").textContent, "");
    });

    it("falls back to the notice if reading the pool throws", async () => {
      const originalError = console.error;
      console.error = () => {};
      try {
        window.chrome.storage.local.get = async (keys) => {
          if (keys.includes("feedCache")) throw new Error("storage unavailable");
          return {};
        };
        window.renderCard({ id: "c0", name: "Cat0", imageUrl: "https://image.org/0.jpg" });

        await failPhoto();
      } finally {
        console.error = originalError;
      }

      assert.ok(document.getElementById("notice").textContent.includes("no longer available"));
    });

    it("cycles within the explore batch, without a new fetch or touching feedCache", async () => {
      const cards = catPool(3);
      let fetchCount = 0;
      let feedCacheWrites = 0;
      window.fetch = async () => {
        fetchCount++;
        return { ok: true, json: async () => ({ cards, radiusMiles: 25 }) };
      };
      window.chrome.storage.local.set = async (val) => {
        if (val.feedCache) feedCacheWrites++;
      };
      await window.exploreArea();
      assert.equal(fetchCount, 1);
      const firstShown = shownName();

      await failPhoto();

      assert.notEqual(shownName(), firstShown, "moved on to another explore card");
      assert.equal(fetchCount, 1);
      assert.equal(feedCacheWrites, 0);
      assert.equal(document.getElementById("explore-banner").hidden, false);
    });
  });

  describe("Save cats (issue #43)", () => {
    const cardData = {
      id: "cat-1",
      name: "Milo",
      breed: "Tabby",
      age: "Adult",
      sex: "Male",
      rescueName: "Second Chance Rescue",
      rescueUrl: "https://rescue.org",
      profileUrl: "https://rescue.org/animals/milo",
      adoptionFee: "$50",
      imageUrl: "https://image.org/cat.jpg",
      originalImageUrl: "https://image.org/cat-original.jpg"
    };

    it("renders unsaved by default when the cat is not in savedCats", async () => {
      window.renderCard(cardData);
      await new Promise((r) => setTimeout(r, 10));

      const saveBtn = document.querySelector(".save-btn");
      assert.ok(saveBtn);
      assert.equal(saveBtn.getAttribute("aria-pressed"), "false");
      assert.equal(saveBtn.classList.contains("saved"), false);
      assert.equal(saveBtn.querySelector("svg").getAttribute("fill"), "none");
    });

    it("renders as already-saved when the cat is already in savedCats", async () => {
      window.chrome.storage.local.get = async () => ({
        savedCats: [{ id: "cat-1", name: "Milo" }]
      });
      window.renderCard(cardData);
      await new Promise((r) => setTimeout(r, 10));

      const saveBtn = document.querySelector(".save-btn");
      assert.equal(saveBtn.getAttribute("aria-pressed"), "true");
      assert.ok(saveBtn.classList.contains("saved"));
      assert.equal(saveBtn.querySelector("svg").getAttribute("fill"), "currentColor");
    });

    it("saves a snapshot of the cat to chrome.storage.local on click", async () => {
      window.chrome.storage.local.get = async () => ({ savedCats: [] });
      let setPayload;
      window.chrome.storage.local.set = async (val) => {
        setPayload = val;
      };
      window.renderCard(cardData);
      await new Promise((r) => setTimeout(r, 10));

      document.querySelector(".save-btn").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(setPayload.savedCats.length, 1);
      const saved = setPayload.savedCats[0];
      assert.equal(saved.id, "cat-1");
      assert.equal(saved.name, "Milo");
      assert.equal(saved.breed, "Tabby");
      assert.equal(saved.profileUrl, "https://rescue.org/animals/milo");
      assert.equal(saved.originalImageUrl, "https://image.org/cat-original.jpg");
      assert.ok(saved.savedAt, "should record when it was saved");

      const saveBtn = document.querySelector(".save-btn");
      assert.equal(saveBtn.getAttribute("aria-pressed"), "true");
      assert.ok(saveBtn.classList.contains("saved"));
    });

    it("removes the cat from chrome.storage.local when unsaving", async () => {
      window.chrome.storage.local.get = async () => ({
        savedCats: [{ id: "cat-1", name: "Milo" }]
      });
      let setPayload;
      window.chrome.storage.local.set = async (val) => {
        setPayload = val;
      };
      window.renderCard(cardData);
      await new Promise((r) => setTimeout(r, 10));

      document.querySelector(".save-btn").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(setPayload.savedCats.length, 0);
      const saveBtn = document.querySelector(".save-btn");
      assert.equal(saveBtn.getAttribute("aria-pressed"), "false");
      assert.equal(saveBtn.classList.contains("saved"), false);
    });

    it("shows a notice and leaves the button state unchanged if storage.set fails", async () => {
      window.chrome.storage.local.get = async () => ({ savedCats: [] });
      window.chrome.storage.local.set = async () => {
        throw new Error("disk full");
      };
      window.console.error = () => {};
      window.renderCard(cardData);
      await new Promise((r) => setTimeout(r, 10));

      document.querySelector(".save-btn").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      const saveBtn = document.querySelector(".save-btn");
      assert.equal(
        saveBtn.getAttribute("aria-pressed"),
        "false",
        "save should not appear to have succeeded"
      );
      assert.ok(document.getElementById("notice").textContent.includes("Couldn't update"));
    });

    describe('header "Saved cats" indicator', () => {
      it("has no has-saved class when there are no saved cats", async () => {
        window.chrome.storage.local.get = async () => ({ savedCats: [] });
        await window.updateSavedHeaderIndicator();

        assert.equal(document.getElementById("saved").classList.contains("has-saved"), false);
      });

      it("gets the has-saved class once there is at least one saved cat", async () => {
        window.chrome.storage.local.get = async () => ({
          savedCats: [{ id: "cat-9", name: "Other" }]
        });
        await window.updateSavedHeaderIndicator();

        assert.ok(document.getElementById("saved").classList.contains("has-saved"));
      });

      it("turns on after saving a cat from the card, and off again after unsaving it", async () => {
        window.chrome.storage.local.get = async () => ({ savedCats: [] });
        window.chrome.storage.local.set = async (val) => {
          window.chrome.storage.local.get = async () => val;
        };
        window.renderCard(cardData);
        await new Promise((r) => setTimeout(r, 10));

        document.querySelector(".save-btn").dispatchEvent(new window.Event("click"));
        await new Promise((r) => setTimeout(r, 10));
        assert.ok(
          document.getElementById("saved").classList.contains("has-saved"),
          "should turn on after saving"
        );

        document.querySelector(".save-btn").dispatchEvent(new window.Event("click"));
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(
          document.getElementById("saved").classList.contains("has-saved"),
          false,
          "should turn back off after unsaving the only saved cat"
        );
      });
    });
  });

  describe("renderCard long-name handling", () => {
    it("adds the name-long modifier once the name passes 18 characters", () => {
      window.renderCard({ name: "Sir Reginald Fluffington III" });
      const h1 = document.querySelector("#card h1");
      assert.ok(h1.classList.contains("name"));
      assert.ok(h1.classList.contains("name-long"));
    });

    it("leaves short names on the default size", () => {
      window.renderCard({ name: "Milo" });
      const h1 = document.querySelector("#card h1");
      assert.ok(h1.classList.contains("name"));
      assert.equal(h1.classList.contains("name-long"), false);
    });
  });
  describe("Share this cat (GitHub issues #27, #34, #35)", () => {
    const shareCardData = {
      name: "Luna",
      breed: "Tabby",
      age: "Adult",
      sex: "Female",
      rescueName: "Happy Paws Rescue",
      rescueUrl: "https://rescue.org",
      profileUrl: "https://rescuegroups.org/animals/luna",
      imageUrl: "https://cdn.rescuegroups.org/pic.jpg"
    };

    function openShareMenu() {
      document.querySelector("#card .share").dispatchEvent(new window.Event("click"));
      return document.querySelector(".share-menu");
    }

    function clickMenuItem(menu, label) {
      const item = [...menu.querySelectorAll(".share-menu-item")].find(
        (el) => el.textContent === label
      );
      assert.ok(item, `expected a "${label}" menu item`);
      item.dispatchEvent(new window.Event("click"));
      return item;
    }

    it("composes the message with the profile link ahead of the Tabby plug, both on their own blank-separated line (issue #35)", () => {
      const message = window.buildShareMessage(shareCardData, shareCardData.profileUrl);
      assert.equal(
        message,
        "Luna (Tabby, Adult, Female) is looking for a home at Happy Paws Rescue.\n\n" +
          "https://rescuegroups.org/animals/luna\n\n" +
          "Meet an adoptable cat every time you open a new tab. Get Tabby: https://chromewebstore.google.com/detail/tabby-new-tab-for-adoptab/elfpnkoboidkgahmoggodpnmekfodcig"
      );
    });

    it('renders a "Share {name}" button even when the platform has no Web Share API (issue #34)', () => {
      delete window.navigator.share;
      window.renderCard(shareCardData);
      const shareButton = document.querySelector("#card .share");
      assert.ok(
        shareButton,
        "explicit channels (WhatsApp, email, etc.) do not depend on the Web Share API"
      );
      assert.equal(shareButton.textContent, "Share Luna");
      assert.equal(shareButton.tagName, "BUTTON");

      const menu = openShareMenu();
      const labels = [...menu.querySelectorAll(".share-menu-item")].map((el) => el.textContent);
      assert.ok(
        !labels.includes("More options…"),
        "no native fallback item when navigator.share is unavailable"
      );
      assert.ok(labels.includes("WhatsApp"));
    });

    describe("Share menu (GitHub issue #34)", () => {
      it("opens with every explicit channel plus a native fallback when navigator.share is available", () => {
        window.navigator.share = async () => {};
        window.renderCard(shareCardData);
        const menu = openShareMenu();
        assert.ok(menu, "clicking the share button should open the menu");
        const labels = [...menu.querySelectorAll(".share-menu-item")].map((el) => el.textContent);
        assert.deepEqual(labels, [
          "WhatsApp",
          "Email",
          "X / Twitter",
          "Facebook",
          "Reddit",
          "Pinterest",
          "Nextdoor",
          "Copy link",
          "More options…"
        ]);
      });

      it("toggles closed when the share button is clicked again", () => {
        window.navigator.share = async () => {};
        window.renderCard(shareCardData);
        openShareMenu();
        assert.ok(document.querySelector(".share-menu"));
        document.querySelector("#card .share").dispatchEvent(new window.Event("click"));
        assert.equal(document.querySelector(".share-menu"), null);
      });

      it("closes on an outside click", async () => {
        window.navigator.share = async () => {};
        window.renderCard(shareCardData);
        openShareMenu();
        // The outside-click listener is attached via a deferred setTimeout so
        // the click that opened the menu doesn't immediately close it again.
        await new Promise((r) => setTimeout(r, 0));
        document.dispatchEvent(new window.Event("click"));
        assert.equal(document.querySelector(".share-menu"), null);
      });

      it("closes on Escape", () => {
        window.navigator.share = async () => {};
        window.renderCard(shareCardData);
        openShareMenu();
        document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
        assert.equal(document.querySelector(".share-menu"), null);
      });

      it("closes automatically when the card re-renders, so a stale menu never lingers", () => {
        window.navigator.share = async () => {};
        window.renderCard(shareCardData);
        openShareMenu();
        assert.ok(document.querySelector(".share-menu"));
        window.renderCard({ ...shareCardData, name: "Milo" });
        assert.equal(document.querySelector(".share-menu"), null);
      });

      it("flips the menu above the button when there is not enough room below it in the viewport", () => {
        window.navigator.share = async () => {};
        Object.defineProperty(window, "innerHeight", { value: 400, configurable: true });
        Object.defineProperty(window, "innerWidth", { value: 800, configurable: true });
        const originalRect = window.HTMLElement.prototype.getBoundingClientRect;
        window.HTMLElement.prototype.getBoundingClientRect = function () {
          if (this.classList.contains("share"))
            return { top: 350, bottom: 390, left: 100, right: 300, width: 200, height: 40 };
          if (this.classList.contains("share-menu"))
            return { top: 0, bottom: 0, left: 0, right: 0, width: 190, height: 300 };
          return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
        };

        let menu;
        try {
          window.renderCard(shareCardData);
          menu = openShareMenu();
        } finally {
          window.HTMLElement.prototype.getBoundingClientRect = originalRect;
        }

        assert.ok(
          parseFloat(menu.style.top) < 350,
          "a menu opening below the button here would run off the bottom of a 400px-tall viewport"
        );
      });

      it("positions the menu below the button when there is enough room", () => {
        window.navigator.share = async () => {};
        Object.defineProperty(window, "innerHeight", { value: 1000, configurable: true });
        Object.defineProperty(window, "innerWidth", { value: 800, configurable: true });
        const originalRect = window.HTMLElement.prototype.getBoundingClientRect;
        window.HTMLElement.prototype.getBoundingClientRect = function () {
          if (this.classList.contains("share"))
            return { top: 200, bottom: 240, left: 100, right: 300, width: 200, height: 40 };
          if (this.classList.contains("share-menu"))
            return { top: 0, bottom: 0, left: 0, right: 0, width: 190, height: 300 };
          return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
        };

        let menu;
        try {
          window.renderCard(shareCardData);
          menu = openShareMenu();
        } finally {
          window.HTMLElement.prototype.getBoundingClientRect = originalRect;
        }

        assert.equal(menu.style.top, "246px");
      });

      it("opens WhatsApp with the composed message", () => {
        let openedUrl;
        window.open = (url) => {
          openedUrl = url;
        };
        window.renderCard(shareCardData);
        clickMenuItem(openShareMenu(), "WhatsApp");

        assert.ok(openedUrl.startsWith("https://wa.me/?text="));
        const message = decodeURIComponent(openedUrl.split("text=")[1]);
        assert.ok(
          message.includes("https://rescuegroups.org/animals/luna\n\n"),
          "the profile link must sit on its own blank-separated line, ahead of the Tabby plug"
        );
      });

      it("opens the mail client via a real, new-tab anchor click (window.open silently fails for mailto: in Chrome) with a subject and the composed message as the body", () => {
        let clickedHref, clickedTarget, clickedRel;
        const originalClick = window.HTMLAnchorElement.prototype.click;
        window.HTMLAnchorElement.prototype.click = function () {
          clickedHref = this.href;
          clickedTarget = this.target;
          clickedRel = this.rel;
        };
        try {
          window.renderCard(shareCardData);
          clickMenuItem(openShareMenu(), "Email");
        } finally {
          window.HTMLAnchorElement.prototype.click = originalClick;
        }

        assert.ok(clickedHref.startsWith("mailto:?subject=Meet%20Luna&body="));
        assert.equal(clickedTarget, "_blank");
        assert.equal(clickedRel, "noreferrer");
        const body = decodeURIComponent(clickedHref.split("body=")[1]);
        assert.ok(body.includes("https://rescuegroups.org/animals/luna"));
        assert.ok(body.includes("Get Tabby:"));
      });

      it("opens an X/Twitter intent with the intro text and the profile url", () => {
        let openedUrl;
        window.open = (url) => {
          openedUrl = url;
        };
        window.renderCard(shareCardData);
        clickMenuItem(openShareMenu(), "X / Twitter");

        assert.ok(openedUrl.startsWith("https://twitter.com/intent/tweet?"));
        assert.ok(
          openedUrl.includes(`url=${encodeURIComponent("https://rescuegroups.org/animals/luna")}`)
        );
        assert.ok(decodeURIComponent(openedUrl).includes("Luna"));
      });

      it("opens the Facebook sharer with just the profile url -- Facebook builds its own card from that page's Open Graph tags", () => {
        let openedUrl;
        window.open = (url) => {
          openedUrl = url;
        };
        window.renderCard(shareCardData);
        clickMenuItem(openShareMenu(), "Facebook");
        assert.equal(
          openedUrl,
          `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent("https://rescuegroups.org/animals/luna")}`
        );
      });

      it("opens Reddit as a self/text post with a title and the composed message as the body -- a link post has no body field and its thumbnail depends on the rescue site's own Open Graph tags, same as Facebook", () => {
        let openedUrl;
        window.open = (url) => {
          openedUrl = url;
        };
        window.renderCard(shareCardData);
        clickMenuItem(openShareMenu(), "Reddit");

        assert.ok(openedUrl.startsWith("https://www.reddit.com/submit?title=Meet%20Luna&text="));
        const body = decodeURIComponent(openedUrl.split("text=")[1]);
        assert.ok(body.includes("https://rescuegroups.org/animals/luna"));
        assert.ok(body.includes("Get Tabby:"));
      });

      it("opens the Pinterest pin intent with a description and the photo-share proxy image, when the backend is a real https url", () => {
        let openedUrl;
        window.open = (url) => {
          openedUrl = url;
        };
        window.renderCard(shareCardData);
        clickMenuItem(openShareMenu(), "Pinterest");

        assert.ok(openedUrl.startsWith("https://www.pinterest.com/pin/create/button/?"));
        assert.ok(
          openedUrl.includes(`url=${encodeURIComponent("https://rescuegroups.org/animals/luna")}`)
        );
        assert.ok(decodeURIComponent(openedUrl).includes("Luna"));
        // This suite's config.js BACKEND_URL is the real dev value,
        // http://localhost:8787 (see scripts/release.js) -- not https, so
        // `media` is correctly omitted here. The included-branch is exactly
        // symmetric (see the guard in newtab.js) and was verified against a
        // real https backend in a real browser rather than duplicated here.
        assert.ok(
          !openedUrl.includes("media="),
          "a non-https backend (local dev) must not send media -- Pinterest fetches it server-side and can't reach localhost, which previously surfaced as an error in Pinterest's own dialog"
        );
        assert.ok(
          openedUrl.includes("description="),
          "the pin should still work without a forced image"
        );
      });

      it("opens the Nextdoor share plugin with the composed message as the body", () => {
        let openedUrl;
        window.open = (url) => {
          openedUrl = url;
        };
        window.renderCard(shareCardData);
        clickMenuItem(openShareMenu(), "Nextdoor");

        assert.ok(openedUrl.startsWith("https://nextdoor.com/sharekit/?source=tabby&body="));
        const body = decodeURIComponent(openedUrl.split("body=")[1]);
        assert.ok(body.includes("https://rescuegroups.org/animals/luna"));
        assert.ok(body.includes("Get Tabby:"));
      });

      it("copies the composed message to the clipboard", async () => {
        let clipboardText;
        window.navigator.clipboard = {
          writeText: async (text) => {
            clipboardText = text;
          }
        };
        window.renderCard(shareCardData);
        clickMenuItem(openShareMenu(), "Copy link");
        await new Promise((r) => setTimeout(r, 10));

        assert.ok(clipboardText.includes("https://rescuegroups.org/animals/luna"));
        assert.ok(document.getElementById("notice").textContent.includes("Copied to clipboard"));
      });

      it("shows an error notice when copying fails", async () => {
        window.navigator.clipboard = {
          writeText: async () => {
            throw new Error("denied");
          }
        };
        window.console.error = () => {};
        window.renderCard(shareCardData);
        clickMenuItem(openShareMenu(), "Copy link");
        await new Promise((r) => setTimeout(r, 10));

        assert.ok(document.getElementById("notice").textContent.includes("Unable to copy"));
      });
    });

    describe('"More options" -- native Web Share API (GitHub issue #27)', () => {
      function activateNativeShare() {
        clickMenuItem(openShareMenu(), "More options…");
      }

      it("shares the photo, text and profile link together when the platform supports file attachments", async () => {
        window.navigator.canShare = () => true;
        let sharedData;
        window.navigator.share = async (data) => {
          sharedData = data;
        };
        window.fetch = async (url) => {
          assert.ok(
            url.includes("/api/photo-share?url="),
            "must fetch through the CORS-safe photo-share proxy, not the CDN directly"
          );
          return {
            ok: true,
            blob: async () => new window.Blob(["fake-photo-bytes"], { type: "image/jpeg" })
          };
        };

        window.renderCard(shareCardData);
        activateNativeShare();
        await new Promise((r) => setTimeout(r, 10));

        assert.ok(sharedData, "navigator.share should have been called");
        assert.equal(sharedData.title, "Meet Luna");
        assert.equal(sharedData.url, "https://rescuegroups.org/animals/luna");
        assert.ok(sharedData.text.includes("Luna"));
        assert.ok(sharedData.text.includes("Happy Paws Rescue"));
        assert.ok(
          sharedData.text.includes("Meet an adoptable cat every time you open a new tab."),
          "must include the Tabby tagline"
        );
        assert.ok(
          sharedData.text.includes("chromewebstore.google.com"),
          "must promote the Tabby listing"
        );
        assert.equal(sharedData.files.length, 1);
        assert.ok(sharedData.files[0] instanceof window.File);
        assert.equal(sharedData.files[0].type, "image/jpeg");
      });

      it("promotes the Edge Add-ons listing instead of the Chrome Web Store when running in Edge", async () => {
        Object.defineProperty(window.navigator, "userAgent", {
          value:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0",
          configurable: true
        });
        window.navigator.canShare = () => true;
        let sharedData;
        window.navigator.share = async (data) => {
          sharedData = data;
        };
        window.fetch = async () => ({
          ok: true,
          blob: async () => new window.Blob(["x"], { type: "image/jpeg" })
        });

        window.renderCard(shareCardData);
        activateNativeShare();
        await new Promise((r) => setTimeout(r, 10));

        assert.ok(sharedData);
        assert.ok(
          sharedData.text.includes("microsoftedge.microsoft.com/addons"),
          "Edge users should get the Edge Add-ons link, not the CWS one"
        );
        assert.ok(
          !sharedData.text.includes("chromewebstore.google.com"),
          "must not also include the Chrome Web Store link"
        );
      });

      it("shares without a photo file when canShare rejects file attachments", async () => {
        window.navigator.canShare = () => false;
        let sharedData;
        window.navigator.share = async (data) => {
          sharedData = data;
        };
        window.fetch = async () => ({
          ok: true,
          blob: async () => new window.Blob(["x"], { type: "image/jpeg" })
        });

        window.renderCard(shareCardData);
        activateNativeShare();
        await new Promise((r) => setTimeout(r, 10));

        assert.ok(sharedData);
        assert.equal(sharedData.files, undefined);
        assert.equal(sharedData.url, "https://rescuegroups.org/animals/luna");
      });

      it("shares without a photo file when the photo-share proxy fetch fails", async () => {
        let sharedData;
        window.navigator.canShare = () => true;
        window.navigator.share = async (data) => {
          sharedData = data;
        };
        window.fetch = async () => ({ ok: false });
        window.console.error = () => {};

        window.renderCard(shareCardData);
        activateNativeShare();
        await new Promise((r) => setTimeout(r, 10));

        assert.ok(sharedData, "a failed photo fetch should not block sharing the link and text");
        assert.equal(sharedData.files, undefined);
      });

      it("treats the user cancelling the native share sheet as a no-op, not an error", async () => {
        window.navigator.canShare = () => true;
        window.navigator.share = async () => {
          const err = new Error("cancelled");
          err.name = "AbortError";
          throw err;
        };
        window.navigator.clipboard = {
          writeText: async () => {
            throw new Error("should not be called");
          }
        };
        window.fetch = async () => ({
          ok: true,
          blob: async () => new window.Blob(["x"], { type: "image/jpeg" })
        });
        const loggedErrors = [];
        window.console.error = (...args) => {
          loggedErrors.push(args);
        };

        window.renderCard(shareCardData);
        activateNativeShare();
        await new Promise((r) => setTimeout(r, 10));

        assert.equal(
          loggedErrors.length,
          0,
          "a user-cancelled share should not be logged as an error"
        );
        assert.equal(document.getElementById("notice").textContent, "");
      });

      it("falls back to copying the details to the clipboard when navigator.share fails for a real reason", async () => {
        window.navigator.canShare = () => true;
        window.navigator.share = async () => {
          throw new Error("share failed");
        };
        let clipboardText;
        window.navigator.clipboard = {
          writeText: async (text) => {
            clipboardText = text;
          }
        };
        window.fetch = async () => ({
          ok: true,
          blob: async () => new window.Blob(["x"], { type: "image/jpeg" })
        });
        window.console.error = () => {};

        window.renderCard(shareCardData);
        activateNativeShare();
        await new Promise((r) => setTimeout(r, 10));

        assert.ok(clipboardText.includes("Luna"));
        assert.ok(clipboardText.includes("https://rescuegroups.org/animals/luna"));
        assert.ok(document.getElementById("notice").textContent.includes("Copied to clipboard"));
      });
    });
  });
  describe("showNotice error vs. informational tone", () => {
    it("defaults to informational: no notice-error class, no warning icon", () => {
      window.showNotice("Finding your location…");
      const notice = document.getElementById("notice");
      assert.equal(notice.classList.contains("notice-error"), false);
      assert.equal(notice.textContent, "Finding your location…");
    });

    it("marks error notices with notice-error and a visible warning icon", () => {
      window.showNotice("Unable to refresh nearby cats right now.", { type: "error" });
      const notice = document.getElementById("notice");
      assert.ok(notice.classList.contains("notice-error"));
      const icon = notice.querySelector('[aria-hidden="true"]');
      assert.ok(icon, "expected an aria-hidden icon element");
      assert.ok(notice.textContent.includes("Unable to refresh nearby cats right now."));
    });

    it("clears the notice-error class when a later info notice replaces an error one", () => {
      window.showNotice("Something went wrong.", { type: "error" });
      window.showNotice("Finding your location…");
      const notice = document.getElementById("notice");
      assert.equal(notice.classList.contains("notice-error"), false);
    });
  });
  describe("Settings buttons", () => {
    it("#settings replaces the current tab with the options page instead of opening a new one", () => {
      let updatedTabId, updatedProps;
      window.chrome.tabs.update = (tabId, props) => {
        updatedTabId = tabId;
        updatedProps = props;
      };
      let openedOptionsPage = false;
      window.chrome.runtime.openOptionsPage = () => {
        openedOptionsPage = true;
      };

      document.getElementById("settings").click();

      assert.equal(updatedTabId, 1);
      assert.equal(updatedProps.url, "chrome-extension://fake-id/extension/options.html");
      assert.equal(openedOptionsPage, false);
    });

    it('#open-settings (shown in the "no cats found" notice) also replaces the current tab', () => {
      let updatedProps;
      window.chrome.tabs.update = (_tabId, props) => {
        updatedProps = props;
      };

      document.getElementById("open-settings").click();

      assert.equal(updatedProps.url, "chrome-extension://fake-id/extension/options.html");
    });

    it("falls back to openOptionsPage when there is no active tab to replace", () => {
      window.chrome.tabs.query = (_query, callback) => callback([]);
      let openedOptionsPage = false;
      window.chrome.runtime.openOptionsPage = () => {
        openedOptionsPage = true;
      };

      document.getElementById("settings").click();

      assert.equal(openedOptionsPage, true);
    });
  });
  describe("FAQ button", () => {
    it("#faq replaces the current tab with the FAQ page", () => {
      let updatedTabId, updatedProps;
      window.chrome.tabs.update = (tabId, props) => {
        updatedTabId = tabId;
        updatedProps = props;
      };

      document.getElementById("faq").click();

      assert.equal(updatedTabId, 1);
      assert.equal(updatedProps.url, "chrome-extension://fake-id/extension/faq.html");
    });

    it("does nothing when there is no active tab to replace", () => {
      window.chrome.tabs.query = (_query, callback) => callback([]);
      let updateCalled = false;
      window.chrome.tabs.update = () => {
        updateCalled = true;
      };

      document.getElementById("faq").click();

      assert.equal(updateCalled, false);
    });
  });
  describe("Saved cats button (issue #43)", () => {
    it("#saved replaces the current tab with the Saved cats page", () => {
      let updatedTabId, updatedProps;
      window.chrome.tabs.update = (tabId, props) => {
        updatedTabId = tabId;
        updatedProps = props;
      };

      document.getElementById("saved").click();

      assert.equal(updatedTabId, 1);
      assert.equal(updatedProps.url, "chrome-extension://fake-id/extension/saved.html");
    });

    it("does nothing when there is no active tab to replace", () => {
      window.chrome.tabs.query = (_query, callback) => callback([]);
      let updateCalled = false;
      window.chrome.tabs.update = () => {
        updateCalled = true;
      };

      document.getElementById("saved").click();

      assert.equal(updateCalled, false);
    });
  });
  describe("renderCard location label (normal mode)", () => {
    it('shows the saved ZIP as the distance basis when locationLabel is "from <zip>"', () => {
      window.renderCard({ name: "Milo", distanceMiles: 5.5 }, { locationLabel: "from 97703" });
      assert.equal(document.querySelector(".distance").textContent, "5.5 mi away from 97703");
    });

    it('shows a "from you" fallback when locationLabel is set that way', () => {
      window.renderCard({ name: "Milo", distanceMiles: 5.5 }, { locationLabel: "from you" });
      assert.equal(document.querySelector(".distance").textContent, "5.5 mi away from you");
    });

    it("exploreLabel takes priority over locationLabel if both are somehow passed", () => {
      window.renderCard(
        { name: "Milo", distanceMiles: 5.5 },
        { locationLabel: "from you", exploreLabel: "Chicago, IL" }
      );
      assert.equal(document.querySelector(".distance").textContent, "5.5 mi away from Chicago, IL");
    });

    it("omits the basis entirely when no label is passed", () => {
      window.renderCard({ name: "Milo", distanceMiles: 5.5 });
      assert.equal(document.querySelector(".distance").textContent, "5.5 mi away");
    });
  });
  it("switches a strongly portrait-oriented photo to the tall, top-anchored crop once it loads", () => {
    window.renderCard({ name: "Milo", imageUrl: "https://image.org/cat.jpg" });

    const img = document.querySelector(".photo");
    assert.equal(
      img.classList.contains("photo-portrait"),
      false,
      "should not switch before natural dimensions are known"
    );

    Object.defineProperty(img, "naturalWidth", { value: 400, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 800, configurable: true });
    img.dispatchEvent(new window.Event("load"));

    assert.ok(img.classList.contains("photo-portrait"));
    assert.equal(img.classList.contains("photo-portrait-mild"), false);
  });
  it("leaves a landscape or square photo on the default box and crop", () => {
    window.renderCard({ name: "Milo", imageUrl: "https://image.org/cat.jpg" });

    const img = document.querySelector(".photo");
    Object.defineProperty(img, "naturalWidth", { value: 800, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 600, configurable: true });
    img.dispatchEvent(new window.Event("load"));

    assert.equal(img.classList.contains("photo-portrait"), false);
    assert.equal(img.classList.contains("photo-portrait-mild"), false);
  });
  it("leaves a near-square photo (technically taller than wide, but not by much) on the default crop", () => {
    window.renderCard({ name: "Milo", imageUrl: "https://image.org/cat.jpg" });

    const img = document.querySelector(".photo");
    // Real-world example: 500x508 intrinsic size, reported as looking too
    // close to square to be worth the portrait treatment.
    Object.defineProperty(img, "naturalWidth", { value: 500, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 508, configurable: true });
    img.dispatchEvent(new window.Event("load"));

    assert.equal(img.classList.contains("photo-portrait"), false);
    assert.equal(img.classList.contains("photo-portrait-mild"), false);
  });
  it("switches to the mild portrait treatment once a photo clears the near-square tolerance", () => {
    window.renderCard({ name: "Milo", imageUrl: "https://image.org/cat.jpg" });

    const img = document.querySelector(".photo");
    // Just over the 1.1x mild tolerance (500 * 1.1 = 550) — pins the exact cutoff.
    Object.defineProperty(img, "naturalWidth", { value: 500, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 560, configurable: true });
    img.dispatchEvent(new window.Event("load"));

    assert.ok(img.classList.contains("photo-portrait-mild"));
    assert.equal(
      img.classList.contains("photo-portrait"),
      false,
      "a mild portrait should not also get the tall treatment"
    );
  });
  it("stays on the mild portrait treatment just under the tall-portrait threshold", () => {
    window.renderCard({ name: "Milo", imageUrl: "https://image.org/cat.jpg" });

    const img = document.querySelector(".photo");
    // Just under the 1.3x tall threshold (500 * 1.3 = 650).
    Object.defineProperty(img, "naturalWidth", { value: 500, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 649, configurable: true });
    img.dispatchEvent(new window.Event("load"));

    assert.ok(img.classList.contains("photo-portrait-mild"));
    assert.equal(img.classList.contains("photo-portrait"), false);
  });
  it("switches to the tall portrait treatment once a photo clears the tall-portrait threshold", () => {
    window.renderCard({ name: "Milo", imageUrl: "https://image.org/cat.jpg" });

    const img = document.querySelector(".photo");
    // Just over the 1.3x tall threshold (500 * 1.3 = 650). Real-world
    // example from issue #64's live sample: this is ~500x652 (Whiskey,
    // Cats for Life Inc.), part of the dominant ~4:3 cluster that used to
    // fall on the wrong side of the old 1.35 cutoff.
    Object.defineProperty(img, "naturalWidth", { value: 500, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 651, configurable: true });
    img.dispatchEvent(new window.Event("load"));

    assert.ok(img.classList.contains("photo-portrait"));
    assert.equal(
      img.classList.contains("photo-portrait-mild"),
      false,
      "a tall portrait should not also carry the mild class"
    );
  });

  describe("content-aware crop", () => {
    const WIDTH = 20;
    const HEIGHT = 40;

    // JSDOM doesn't implement a real 2D canvas context, so getContext() is
    // stubbed to return a fake one whose getImageData() hands back
    // synthetic pixel data with a controlled energy profile, instead of
    // whatever drawImage() would have actually rendered.
    function stubCanvasWithPixels(pixelFn) {
      window.HTMLCanvasElement.prototype.getContext = function () {
        return {
          drawImage() {},
          getImageData(x, y, width, height) {
            const data = new Uint8ClampedArray(width * height * 4);
            for (let py = 0; py < height; py++) {
              for (let px = 0; px < width; px++) {
                const value = pixelFn(px, py);
                const o = (py * width + px) * 4;
                data[o] = data[o + 1] = data[o + 2] = value;
                data[o + 3] = 255;
              }
            }
            return { data, width, height };
          }
        };
      };
    }

    function loadPortraitImage() {
      window.renderCard({ name: "Milo", imageUrl: "https://cdn.rescuegroups.org/pic.jpg" });
      const img = document.querySelector(".photo");
      Object.defineProperty(img, "naturalWidth", { value: 500, configurable: true });
      Object.defineProperty(img, "naturalHeight", { value: 700, configurable: true }); // tall portrait
      img.dispatchEvent(new window.Event("load"));
      return img;
    }

    it("anchors to a high-contrast band instead of the default top when the signal is strong", async () => {
      window.fetch = async () => ({ ok: true, blob: async () => ({}) });
      window.createImageBitmap = async () => ({ width: WIDTH, height: HEIGHT });
      // Uniform everywhere except a strong checkerboard band at rows 10-19
      // (25%-50% of the image height) -- real subject-like local contrast
      // against a flat background.
      stubCanvasWithPixels((x, y) => (y >= 10 && y < 20 ? ((x + y) % 2 === 0 ? 0 : 255) : 100));

      const img = loadPortraitImage();
      await new Promise((r) => setTimeout(r, 20));

      assert.ok(img.style.objectPosition, "a strong signal should set an explicit object-position");
      const percent = Number(img.style.objectPosition.split(" ")[1].replace("%", ""));
      assert.ok(
        percent > 15 && percent < 60,
        `expected the anchor near the 25%-50% band, got ${percent}%`
      );
    });

    it("leaves the CSS default untouched when the photo has no localized signal (uniform)", async () => {
      window.fetch = async () => ({ ok: true, blob: async () => ({}) });
      window.createImageBitmap = async () => ({ width: WIDTH, height: HEIGHT });
      stubCanvasWithPixels(() => 128); // perfectly flat -- zero edge energy anywhere

      const img = loadPortraitImage();
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(
        img.style.objectPosition,
        "",
        "a flat photo has no basis for overriding the default top anchor"
      );
    });

    it("leaves the CSS default untouched when the analysis fetch fails", async () => {
      window.fetch = async () => ({ ok: false });
      window.createImageBitmap = async () => {
        throw new Error("should not be called");
      };

      const img = loadPortraitImage();
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(img.style.objectPosition, "");
    });

    it("leaves the CSS default untouched when the analysis fetch throws (network error)", async () => {
      window.fetch = async () => {
        throw new Error("network down");
      };

      const img = loadPortraitImage();
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(img.style.objectPosition, "");
    });

    it("requests the analysis thumbnail through the backend proxy, not RescueGroups directly", async () => {
      let requestedUrl;
      window.fetch = async (url) => {
        requestedUrl = url;
        return { ok: true, blob: async () => ({}) };
      };
      window.createImageBitmap = async () => ({ width: WIDTH, height: HEIGHT });
      stubCanvasWithPixels(() => 128);

      loadPortraitImage();
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(
        requestedUrl,
        "http://localhost:8787/api/photo-thumb?url=https%3A%2F%2Fcdn.rescuegroups.org%2Fpic.jpg"
      );
    });

    it("does not run at all for a landscape or square photo", async () => {
      let fetchCalled = false;
      window.fetch = async () => {
        fetchCalled = true;
        return { ok: true, blob: async () => ({}) };
      };

      window.renderCard({ name: "Milo", imageUrl: "https://cdn.rescuegroups.org/pic.jpg" });
      const img = document.querySelector(".photo");
      Object.defineProperty(img, "naturalWidth", { value: 800, configurable: true });
      Object.defineProperty(img, "naturalHeight", { value: 600, configurable: true });
      img.dispatchEvent(new window.Event("load"));
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(fetchCalled, false);
    });
  });
  it("getSeenIds treats a null or missing feedCache as no seen ids", () => {
    assert.deepEqual(window.getSeenIds(null), []);
    assert.deepEqual(window.getSeenIds(undefined), []);
    assert.deepEqual(window.getSeenIds({}), []);
    assert.deepEqual(window.getSeenIds({ seenIds: ["1", "2"] }), ["1", "2"]);
  });
  it("nextCard selects unseen cards and updates seenIds correctly", () => {
    const cards = [
      { id: "1", name: "Cat 1" },
      { id: "2", name: "Cat 2" },
      { id: "3", name: "Cat 3" }
    ];

    // 1. Normal unseen-pool selection
    let { selected, nextSeenIds } = window.nextCard(cards, []);
    assert.ok(["1", "2", "3"].includes(selected.id));
    assert.deepEqual(nextSeenIds, [selected.id]);

    let { selected: selected2, nextSeenIds: nextSeenIds2 } = window.nextCard(cards, nextSeenIds);
    assert.ok(["1", "2", "3"].includes(selected2.id));
    assert.notEqual(selected.id, selected2.id);
    assert.equal(nextSeenIds2.length, 2);
    assert.ok(nextSeenIds2.includes(selected.id));
    assert.ok(nextSeenIds2.includes(selected2.id));

    let { selected: selected3, nextSeenIds: nextSeenIds3 } = window.nextCard(cards, nextSeenIds2);
    assert.ok(["1", "2", "3"].includes(selected3.id));
    assert.notEqual(selected.id, selected3.id);
    assert.notEqual(selected2.id, selected3.id);
    assert.equal(nextSeenIds3.length, 3);
    assert.ok(nextSeenIds3.includes(selected.id));
    assert.ok(nextSeenIds3.includes(selected2.id));
    assert.ok(nextSeenIds3.includes(selected3.id));

    // 2. The reset case: all cards have been seen
    // At this point, nextSeenIds3 has all ids.
    let { selected: resetSelected, nextSeenIds: resetSeenIds } = window.nextCard(
      cards,
      nextSeenIds3
    );
    assert.ok(["1", "2", "3"].includes(resetSelected.id));
    assert.deepEqual(
      resetSeenIds,
      [resetSelected.id],
      "reset seenIds should only contain the newly selected id"
    );

    // Ensure the next card selected after reset is not the same as the reset card
    let { selected: afterResetSelected, nextSeenIds: afterResetSeenIds } = window.nextCard(
      cards,
      resetSeenIds
    );
    assert.notEqual(
      resetSelected.id,
      afterResetSelected.id,
      "selected card differs from what would repeat a stale id"
    );
    assert.deepEqual(afterResetSeenIds.sort(), [resetSelected.id, afterResetSelected.id].sort());
  });

  describe("resolveLocation", () => {
    it("returns saved location if valid", async () => {
      const result = await window.resolveLocation({ location: { lat: 10, lon: 20 } }, true);
      assert.deepEqual(result, { lat: 10, lon: 20 });
    });

    it("prompts browser if requested and no saved location", async () => {
      window.navigator.geolocation = {
        getCurrentPosition: (success) => success({ coords: { latitude: 30, longitude: 40 } })
      };
      let savedSettings;
      window.chrome.storage.local.set = async (val) => {
        savedSettings = val;
      };

      const result = await window.resolveLocation({}, true);
      assert.deepEqual(result, { lat: 30, lon: 40 });
      assert.deepEqual(savedSettings, { settings: { location: { lat: 30, lon: 40 } } });
    });

    it("falls back to ZIP if prompt fails", async () => {
      window.navigator.geolocation = {
        getCurrentPosition: (success, error) => error(new Error("denied"))
      };
      const result = await window.resolveLocation({ postalcode: "12345" }, true);
      assert.deepEqual(result, { postalcode: "12345" });
    });

    it("falls back to ZIP if not prompting and no saved location", async () => {
      const result = await window.resolveLocation({ postalcode: "12345" }, false);
      assert.deepEqual(result, { postalcode: "12345" });
    });

    it("returns null if no location can be resolved", async () => {
      const result = await window.resolveLocation({}, false);
      assert.strictEqual(result, null);
    });
  });

  describe("refresh", () => {
    beforeEach(() => {
      window.chrome.storage.local.get = async () => ({ feedCache: {} });
    });

    it("does not throw when stored feedCache is null (e.g. after a prior failed refresh)", async () => {
      window.chrome.storage.local.get = async () => ({ feedCache: null });
      let savedCache;
      window.chrome.storage.local.set = async (val) => {
        if (val.feedCache) savedCache = val.feedCache;
      };
      window.fetch = async () => ({
        ok: true,
        json: async () => ({ cards: [{ id: "1", name: "Cat1" }], radiusMiles: 10 })
      });

      await window.refresh({ postalcode: "12345" });

      assert.ok(savedCache);
      assert.deepEqual(savedCache.seenIds, ["1"]);
    });

    it("updates cache and renders card on success", async () => {
      let savedCache;
      window.chrome.storage.local.set = async (val) => {
        if (val.feedCache) savedCache = val.feedCache;
      };
      let fetchedUrl;
      window.fetch = async (url) => {
        fetchedUrl = url;
        return {
          ok: true,
          json: async () => ({
            cards: [{ id: "1", name: "Cat1" }],
            radiusMiles: 10
          })
        };
      };

      await window.refresh({ postalcode: "12345" });
      assert.equal(fetchedUrl, "http://localhost:8787/api/nearby-cats");
      assert.ok(savedCache);
      assert.equal(savedCache.cards.length, 1);
      assert.equal(savedCache.radiusMiles, 10);
      assert.deepEqual(savedCache.seenIds, ["1"]);

      const card = document.getElementById("card");
      assert.equal(card.hidden, false);
      assert.equal(card.querySelector("h1").textContent, "Cat1");

      const notice = document.getElementById("notice");
      assert.equal(notice.textContent, "");
    });

    it("shows notice and hides card on empty results", async () => {
      window.fetch = async () => ({
        ok: true,
        json: async () => ({ cards: [], radiusMiles: 5 })
      });

      await window.refresh({ postalcode: "12345" });
      const card = document.getElementById("card");
      const notice = document.getElementById("notice");
      assert.equal(card.hidden, true);
      assert.ok(notice.textContent.includes("No available cats"));
      assert.ok(
        notice.classList.contains("notice-error"),
        "an empty-results notice needs the user to act, so it should read as an error"
      );
    });

    it("offers both a zip-code and an explore-another-city link on empty results (GitHub issue #29)", async () => {
      window.fetch = async () => ({
        ok: true,
        json: async () => ({ cards: [], radiusMiles: 5 })
      });

      await window.refresh({ postalcode: "12345" });
      const notice = document.getElementById("notice");
      const links = notice.querySelectorAll(".notice-link");
      assert.equal(links.length, 2);
      assert.equal(links[0].textContent, "zip code");
      assert.equal(links[0].dataset.action, "open-settings");
      assert.equal(links[1].textContent, "explore another city");
      assert.equal(links[1].dataset.action, "start-explore");
      // The links must read as part of one flowing sentence, not floating
      // text disconnected from the surrounding message.
      assert.equal(
        notice.querySelector(".notice-body").textContent,
        "No available cats were found within 5 miles. Try using a different zip code or explore another city."
      );

      let fetchedBody;
      window.fetch = async (url, opts) => {
        fetchedBody = JSON.parse(opts.body);
        return {
          ok: true,
          json: async () => ({ cards: [{ id: "explore-1", name: "ExploreCat" }], radiusMiles: 25 })
        };
      };
      links[1].dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      assert.ok(
        fetchedBody,
        'clicking "explore another city" should trigger the same explore fetch as the header Explore button'
      );
      assert.equal(document.getElementById("card").querySelector("h1").textContent, "ExploreCat");
      assert.equal(document.getElementById("explore-banner").hidden, false);
    });

    it("resets to page 1 when a later page comes back exhausted and empty", async () => {
      window.chrome.storage.local.get = async () => ({
        feedCache: {
          cards: [{ id: "1" }],
          fetchedAt: Date.now(),
          location: { postalcode: "12345" },
          page: 4,
          seenIds: ["1"]
        }
      });
      let savedCache;
      window.chrome.storage.local.set = async (val) => {
        if (val.feedCache) savedCache = val.feedCache;
      };
      const requestedPages = [];
      window.fetch = async (url, opts) => {
        const { page } = JSON.parse(opts.body);
        requestedPages.push(page);
        if (page === 5)
          return { ok: true, json: async () => ({ cards: [], radiusMiles: 250, exhausted: true }) };
        return {
          ok: true,
          json: async () => ({
            cards: [{ id: "p1cat", name: "Cat1" }],
            radiusMiles: 250,
            exhausted: true
          })
        };
      };

      await window.refresh({ postalcode: "12345" });

      assert.deepEqual(
        requestedPages,
        [5, 1],
        "page 5 came back empty+exhausted, so it should retry at page 1"
      );
      assert.equal(savedCache.page, 1);
      assert.equal(savedCache.cards.length, 1);
      const card = document.getElementById("card");
      assert.equal(
        card.hidden,
        false,
        "a successful page-1 retry should render a card, not the dead-end notice"
      );
    });

    it("does not retry and shows the dead-end notice when page 1 itself is exhausted and empty", async () => {
      window.chrome.storage.local.get = async () => ({ feedCache: null });
      const requestedPages = [];
      window.fetch = async (url, opts) => {
        requestedPages.push(JSON.parse(opts.body).page);
        return { ok: true, json: async () => ({ cards: [], radiusMiles: 250, exhausted: true }) };
      };

      await window.refresh({ postalcode: "99999" });

      assert.deepEqual(
        requestedPages,
        [1],
        "page 1 empty+exhausted means no cats anywhere nearby, not a pagination overrun — no retry"
      );
      const card = document.getElementById("card");
      const notice = document.getElementById("notice");
      assert.equal(card.hidden, true);
      assert.ok(notice.textContent.includes("No available cats"));
    });

    it("does not retry when a later page is empty but not exhausted", async () => {
      window.chrome.storage.local.get = async () => ({
        feedCache: {
          cards: [{ id: "1" }],
          fetchedAt: Date.now(),
          location: { postalcode: "12345" },
          page: 2,
          seenIds: ["1"]
        }
      });
      const requestedPages = [];
      window.fetch = async (url, opts) => {
        requestedPages.push(JSON.parse(opts.body).page);
        return { ok: true, json: async () => ({ cards: [], radiusMiles: 250, exhausted: false }) };
      };

      await window.refresh({ postalcode: "12345" });

      assert.deepEqual(
        requestedPages,
        [3],
        "not exhausted means this is just a gap page, not the end of pagination — no retry"
      );
      const notice = document.getElementById("notice");
      assert.ok(notice.textContent.includes("No available cats"));
    });

    it("throws error on failure", async () => {
      window.fetch = async () => ({
        ok: false,
        json: async () => ({ error: "Server error" })
      });

      try {
        await window.refresh({ postalcode: "12345" });
        assert.fail("should have thrown");
      } catch (e) {
        assert.equal(e.message, "Server error");
      }
    });

    it("requests page 1 for a brand-new location with no prior cache", async () => {
      window.chrome.storage.local.get = async () => ({ feedCache: null });
      let fetchedBody;
      window.fetch = async (url, opts) => {
        fetchedBody = JSON.parse(opts.body);
        return {
          ok: true,
          json: async () => ({ cards: [{ id: "1", name: "Cat1" }], radiusMiles: 10 })
        };
      };

      await window.refresh({ postalcode: "12345" });
      assert.deepEqual(fetchedBody, { location: { postalcode: "12345" }, page: 1 });
    });

    it("advances to the next page on a repeat refresh for the same location", async () => {
      window.chrome.storage.local.get = async () => ({
        feedCache: {
          cards: [{ id: "1" }],
          fetchedAt: Date.now(),
          location: { postalcode: "12345" },
          page: 1,
          seenIds: ["1"]
        }
      });
      let fetchedBody;
      window.fetch = async (url, opts) => {
        fetchedBody = JSON.parse(opts.body);
        return {
          ok: true,
          json: async () => ({ cards: [{ id: "2", name: "Cat2" }], radiusMiles: 10 })
        };
      };

      await window.refresh({ postalcode: "12345" });
      assert.deepEqual(fetchedBody, { location: { postalcode: "12345" }, page: 2 });
    });

    it("resets to page 1 when the location has changed since the last cache", async () => {
      window.chrome.storage.local.get = async () => ({
        feedCache: {
          cards: [{ id: "1" }],
          fetchedAt: Date.now(),
          location: { postalcode: "12345" },
          page: 3,
          seenIds: ["1"]
        }
      });
      let fetchedBody;
      window.fetch = async (url, opts) => {
        fetchedBody = JSON.parse(opts.body);
        return {
          ok: true,
          json: async () => ({ cards: [{ id: "2", name: "Cat2" }], radiusMiles: 10 })
        };
      };

      await window.refresh({ postalcode: "99999" });
      assert.deepEqual(fetchedBody, { location: { postalcode: "99999" }, page: 1 });
    });

    it("stores the fetched location and page on the resulting feedCache", async () => {
      window.chrome.storage.local.get = async () => ({ feedCache: null });
      let savedCache;
      window.chrome.storage.local.set = async (val) => {
        if (val.feedCache) savedCache = val.feedCache;
      };
      window.fetch = async () => ({
        ok: true,
        json: async () => ({ cards: [{ id: "1", name: "Cat1" }], radiusMiles: 10 })
      });

      await window.refresh({ postalcode: "12345" });
      assert.deepEqual(savedCache.location, { postalcode: "12345" });
      assert.equal(savedCache.page, 1);
    });

    it("keeps unseen cards from the previous batch, drops seen ones, and merges in newly fetched cards", async () => {
      window.chrome.storage.local.get = async () => ({
        feedCache: {
          cards: [
            { id: "1", name: "Cat1" },
            { id: "2", name: "Cat2" },
            { id: "3", name: "Cat3" }
          ],
          fetchedAt: Date.now(),
          location: { postalcode: "12345" },
          page: 1,
          seenIds: ["1", "2"] // '3' is still unseen
        }
      });
      let savedCache;
      window.chrome.storage.local.set = async (val) => {
        if (val.feedCache) savedCache = val.feedCache;
      };
      window.fetch = async () => ({
        ok: true,
        json: async () => ({
          cards: [
            { id: "4", name: "Cat4" },
            { id: "5", name: "Cat5" }
          ],
          radiusMiles: 25
        })
      });

      await window.refresh({ postalcode: "12345" });

      const ids = savedCache.cards.map((c) => c.id).sort();
      assert.deepEqual(
        ids,
        ["3", "4", "5"],
        "seen cards 1 and 2 are dropped; unseen card 3 survives; 4 and 5 are merged in"
      );
    });

    it("does not let a card the fetch re-returns appear twice, or let a previously-seen card sneak back in", async () => {
      window.chrome.storage.local.get = async () => ({
        feedCache: {
          cards: [
            { id: "1", name: "Cat1" },
            { id: "2", name: "Cat2" }
          ],
          fetchedAt: Date.now(),
          location: { postalcode: "12345" },
          page: 1,
          seenIds: ["1"] // '2' is still unseen
        }
      });
      let savedCache;
      window.chrome.storage.local.set = async (val) => {
        if (val.feedCache) savedCache = val.feedCache;
      };
      // The fetch re-returns both the already-seen card '1' and the
      // still-kept unseen card '2', alongside one genuinely new card '3'.
      window.fetch = async () => ({
        ok: true,
        json: async () => ({
          cards: [
            { id: "1", name: "Cat1" },
            { id: "2", name: "Cat2" },
            { id: "3", name: "Cat3" }
          ],
          radiusMiles: 25
        })
      });

      await window.refresh({ postalcode: "12345" });

      const ids = savedCache.cards.map((c) => c.id).sort();
      assert.deepEqual(
        ids,
        ["2", "3"],
        "card 1 must not reappear (already seen) and card 2 must not be duplicated"
      );
    });

    it("does not inflate seenIds with stale entries after a merge, so the seen-ratio math stays accurate", async () => {
      window.chrome.storage.local.get = async () => ({
        feedCache: {
          cards: [
            { id: "1", name: "Cat1" },
            { id: "2", name: "Cat2" },
            { id: "3", name: "Cat3" }
          ],
          fetchedAt: Date.now(),
          location: { postalcode: "12345" },
          page: 1,
          seenIds: ["1", "2"] // '3' is still unseen
        }
      });
      let savedCache;
      window.chrome.storage.local.set = async (val) => {
        if (val.feedCache) savedCache = val.feedCache;
      };
      window.fetch = async () => ({
        ok: true,
        json: async () => ({
          cards: [
            { id: "4", name: "Cat4" },
            { id: "5", name: "Cat5" }
          ],
          radiusMiles: 25
        })
      });

      await window.refresh({ postalcode: "12345" });

      // Merged pool is ['3', '4', '5'] (3 cards); exactly one gets marked
      // seen by nextCard() picking the card to display. seenIds must not
      // carry forward the now-dropped '1'/'2' ids, or the ratio would read
      // as artificially high against the new pool.
      assert.equal(savedCache.seenIds.length, 1);
      assert.ok(["3", "4", "5"].includes(savedCache.seenIds[0]));
    });

    it("preserves still-unseen leftovers even when the location fully exhausts and restarts at page 1", async () => {
      window.chrome.storage.local.get = async () => ({
        feedCache: {
          cards: [
            { id: "1", name: "Cat1" },
            { id: "leftover", name: "CatLeftover" }
          ],
          fetchedAt: Date.now(),
          location: { postalcode: "12345" },
          page: 4,
          seenIds: ["1"] // 'leftover' is still unseen
        }
      });
      let savedCache;
      window.chrome.storage.local.set = async (val) => {
        if (val.feedCache) savedCache = val.feedCache;
      };
      const requestedPages = [];
      window.fetch = async (url, opts) => {
        const { page } = JSON.parse(opts.body);
        requestedPages.push(page);
        if (page === 5)
          return { ok: true, json: async () => ({ cards: [], radiusMiles: 250, exhausted: true }) };
        return {
          ok: true,
          json: async () => ({
            cards: [{ id: "restarted", name: "CatRestarted" }],
            radiusMiles: 25,
            exhausted: true
          })
        };
      };

      await window.refresh({ postalcode: "12345" });

      assert.deepEqual(requestedPages, [5, 1]);
      const ids = savedCache.cards.map((c) => c.id).sort();
      assert.deepEqual(
        ids,
        ["leftover", "restarted"],
        "the never-shown leftover survives the restart alongside the fresh page-1 batch"
      );
      assert.equal(savedCache.page, 1);
    });
  });

  describe("start", () => {
    beforeEach(() => {
      window.chrome.storage.local.get = async () => ({
        settings: { postalcode: "12345" },
        feedCache: null
      });
      window.fetch = async () => ({
        ok: true,
        json: async () => ({ cards: [{ id: "1", name: "Cat1" }], radiusMiles: 10 })
      });
    });

    it("handles fresh cache", async () => {
      window.chrome.storage.local.get = async () => ({
        settings: { postalcode: "12345", location: { lat: 1, lon: 2 } },
        feedCache: {
          cards: [{ id: "1", name: "Cat1" }],
          fetchedAt: Date.now() - 1000 * 60, // 1 min old (fresh)
          seenIds: []
        }
      });

      let fetchCalled = false;
      window.fetch = async () => {
        fetchCalled = true;
      };

      await window.start();

      assert.equal(fetchCalled, false);
      const card = document.getElementById("card");
      assert.equal(card.hidden, false);
      assert.equal(card.querySelector("h1").textContent, "Cat1");
    });

    it("handles stale-while-revalidate", async () => {
      window.chrome.storage.local.get = async () => ({
        settings: { postalcode: "12345", location: { lat: 1, lon: 2 } },
        feedCache: {
          cards: [{ id: "1", name: "CatStale" }],
          fetchedAt: Date.now() - 1000 * 60 * 10, // 10 mins old (stale but valid)
          seenIds: ["1"] // fully seen, so the seen-ratio gate allows a refresh
        }
      });

      let fetchCalled = false;
      window.fetch = async () => {
        fetchCalled = true;
        return {
          ok: true,
          json: async () => ({ cards: [{ id: "2", name: "CatFresh" }], radiusMiles: 10 })
        };
      };

      // We await the returned promise from start()
      await window.start();

      assert.equal(fetchCalled, true);
      const card = document.getElementById("card");
      assert.equal(card.hidden, false);
      // Because we awaited start(), refresh has finished and we see the fresh cat.
      // (Wait, actually in _start the stale card is rendered *first*, then refresh is awaited and renders the fresh one.)
      assert.equal(card.querySelector("h1").textContent, "CatFresh");
    });

    it("does not refresh when under the seen-ratio threshold, however old the cache is", async () => {
      window.chrome.storage.local.get = async () => ({
        settings: { postalcode: "12345", location: { lat: 1, lon: 2 } },
        feedCache: {
          cards: [
            { id: "1", name: "CatA" },
            { id: "2", name: "CatB" }
          ],
          // Old, but inside the 7-day revalidation window. A refresh (a new
          // page of cats) never fires off elapsed time alone -- STALE_MS was
          // removed for that reason; only the seen ratio triggers one. Age past
          // 3 days triggers a separate, page-free revalidation instead (see
          // 'stale pool revalidation' below).
          fetchedAt: Date.now() - 1000 * 60 * 60 * 24,
          seenIds: [] // 0 of 2 seen — well under the 85% refresh threshold
        }
      });

      let fetchCalled = false;
      window.fetch = async () => {
        fetchCalled = true;
        return { ok: true, json: async () => ({ cards: [], radiusMiles: 10 }) };
      };

      await window.start();

      assert.equal(
        fetchCalled,
        false,
        "a low seen ratio should not trigger a background refresh, regardless of age"
      );
      const card = document.getElementById("card");
      assert.equal(card.hidden, false);
      assert.ok(["CatA", "CatB"].includes(card.querySelector("h1").textContent));
      // No refresh is actually happening, so the "while we refresh" notice must not show.
      assert.equal(document.getElementById("notice").textContent, "");
    });

    it("does not refresh at 70% seen — below the 85% threshold", async () => {
      const cards = Array.from({ length: 10 }, (_, i) => ({ id: String(i), name: `Cat${i}` }));
      window.chrome.storage.local.get = async () => ({
        settings: { postalcode: "12345", location: { lat: 1, lon: 2 } },
        feedCache: {
          cards,
          fetchedAt: Date.now() - 1000 * 60 * 10, // past FRESH_MS
          seenIds: cards.slice(0, 7).map((c) => c.id) // 7 of 10 seen = 70%
        }
      });

      let fetchCalled = false;
      window.fetch = async () => {
        fetchCalled = true;
        return { ok: true, json: async () => ({ cards: [], radiusMiles: 10 }) };
      };

      await window.start();

      assert.equal(
        fetchCalled,
        false,
        "70% seen is under the 85% threshold, so no refresh should fire"
      );
    });

    it("refreshes once the seen ratio crosses 85%", async () => {
      const cards = Array.from({ length: 10 }, (_, i) => ({ id: String(i), name: `Cat${i}` }));
      window.chrome.storage.local.get = async () => ({
        settings: { postalcode: "12345", location: { lat: 1, lon: 2 } },
        feedCache: {
          cards,
          fetchedAt: Date.now() - 1000 * 60 * 10, // past FRESH_MS
          seenIds: cards.slice(0, 9).map((c) => c.id) // 9 of 10 seen = 90%
        }
      });

      let fetchCalled = false;
      window.fetch = async () => {
        fetchCalled = true;
        return {
          ok: true,
          json: async () => ({ cards: [{ id: "new", name: "NewCat" }], radiusMiles: 10 })
        };
      };

      await window.start();

      assert.equal(
        fetchCalled,
        true,
        "90% seen crosses the 85% threshold and should trigger a refresh"
      );
    });

    it("shows the saved ZIP as the distance basis in normal mode after a refresh", async () => {
      window.chrome.storage.local.get = async () => ({
        settings: { postalcode: "97703", location: { lat: 1, lon: 2 } },
        feedCache: null
      });
      window.fetch = async () => ({
        ok: true,
        json: async () => ({
          cards: [{ id: "1", name: "Cat1", distanceMiles: 4.2 }],
          radiusMiles: 10
        })
      });

      await window.start();

      assert.equal(document.querySelector(".distance").textContent, "4.2 mi away from 97703");
    });

    it('falls back to "from you" in normal mode when only browser-geolocation coordinates are on file', async () => {
      window.chrome.storage.local.get = async () => ({
        settings: { postalcode: "", location: { lat: 1, lon: 2 } },
        feedCache: null
      });
      window.fetch = async () => ({
        ok: true,
        json: async () => ({
          cards: [{ id: "1", name: "Cat1", distanceMiles: 4.2 }],
          radiusMiles: 10
        })
      });

      await window.start();

      assert.equal(document.querySelector(".distance").textContent, "4.2 mi away from you");
    });

    it("shows the saved ZIP as the distance basis for a card served straight from cache", async () => {
      window.chrome.storage.local.get = async () => ({
        settings: { postalcode: "97703", location: { lat: 1, lon: 2 } },
        feedCache: {
          cards: [{ id: "1", name: "Cat1", distanceMiles: 4.2 }],
          fetchedAt: Date.now() - 1000 * 60, // 1 min old (fresh)
          seenIds: []
        }
      });

      await window.start();

      assert.equal(document.querySelector(".distance").textContent, "4.2 mi away from 97703");
    });

    it("shows no-location panel if no location", async () => {
      window.chrome.storage.local.get = async () => ({
        settings: {},
        feedCache: null
      });

      await window.start();

      const locPanel = document.getElementById("location-panel");
      assert.equal(locPanel.hidden, false);
    });

    it("immediately hides the location panel and shows in-progress text on click", async () => {
      window.chrome.storage.local.get = async () => ({
        settings: {},
        feedCache: null
      });
      window.navigator.geolocation = {
        getCurrentPosition: (success) => success({ coords: { latitude: 30, longitude: 40 } })
      };

      // Let the initial page-load start() call finish so the location panel
      // (and its "Use my location" button) is showing, as it would be on a
      // fresh install with no saved location.
      await new Promise((r) => setTimeout(r, 10));

      const useLocationBtn = document.getElementById("use-location");
      const locationPanel = document.getElementById("location-panel");
      const notice = document.getElementById("notice");
      assert.equal(locationPanel.hidden, false);

      useLocationBtn.dispatchEvent(new window.Event("click"));

      // Assert synchronously, before the geolocation/fetch chain resolves,
      // so this only passes if the UI updates before the ~3-5s round trip.
      assert.equal(locationPanel.hidden, true);
      assert.equal(notice.textContent, "Finding your location…");

      await new Promise((r) => setTimeout(r, 10));

      const card = document.getElementById("card");
      assert.equal(card.querySelector("h1").textContent, "Cat1");
      // Success: the panel stays hidden and the transient message was
      // overwritten by renderCard()'s own notice clear.
      assert.equal(locationPanel.hidden, true);
      assert.equal(notice.textContent, "");
    });

    it("shows a message and re-shows the panel when no location can be determined", async () => {
      window.chrome.storage.local.get = async () => ({
        settings: {},
        feedCache: null
      });
      window.navigator.geolocation = {
        getCurrentPosition: (success, error) => error(new Error("User denied Geolocation"))
      };

      await new Promise((r) => setTimeout(r, 10));

      const useLocationBtn = document.getElementById("use-location");
      const locationPanel = document.getElementById("location-panel");
      const notice = document.getElementById("notice");

      useLocationBtn.dispatchEvent(new window.Event("click"));

      await new Promise((r) => setTimeout(r, 10));

      assert.equal(locationPanel.hidden, false);
      assert.ok(notice.textContent.includes("Unable to determine your location"));
    });

    it("logs and shows a notice with a report-issue link when refresh fails generically", async () => {
      window.fetch = async () => ({
        ok: false,
        json: async () => ({ error: "Server error" })
      });

      const loggedErrors = [];
      window.console.error = (...args) => {
        loggedErrors.push(args);
      };

      await window.start();

      assert.equal(loggedErrors.length, 1);
      assert.equal(loggedErrors[0][0], "[tabby]");
      assert.equal(loggedErrors[0][1].message, "Server error");

      const notice = document.getElementById("notice");
      assert.ok(notice.textContent.length > 0);
      const link = notice.querySelector(".notice-link");
      assert.ok(link, "a report-issue link should be rendered for a non-ZIP failure");
      assert.equal(link.dataset.action, "report-issue");
      assert.equal(link.textContent, "Report an issue");

      let opened;
      window.open = (url) => {
        opened = url;
      };
      link.dispatchEvent(new window.Event("click"));
      assert.equal(opened, "https://github.com/BrandonML/tabby/issues");
    });

    it("shows the zip-code settings link (not report-issue) when refresh fails on an invalid ZIP", async () => {
      window.fetch = async () => ({
        ok: false,
        json: async () => ({
          error: "Provide a five-digit postal code or valid latitude and longitude."
        })
      });
      window.console.error = () => {};

      await window.start();

      const notice = document.getElementById("notice");
      const link = notice.querySelector(".notice-link");
      assert.ok(link);
      assert.equal(link.dataset.action, "open-settings");
      assert.equal(link.textContent, "zip code");
    });

    it("shows an offline-specific notice (no report-issue/zip links) when refresh fails while offline", async () => {
      Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
      window.fetch = async () => {
        throw new TypeError("Failed to fetch");
      };
      window.console.error = () => {};

      await window.start();

      const notice = document.getElementById("notice");
      assert.ok(
        notice.textContent.includes("offline"),
        `expected an offline-specific notice, got: ${notice.textContent}`
      );
      assert.equal(
        notice.querySelector(".notice-link"),
        null,
        "offline notice should not offer a report-issue or zip-code shortcut"
      );
    });

    it("prevents multiple concurrent executions", async () => {
      const p1 = window.start();
      const p2 = window.start();

      assert.strictEqual(p1, p2, "start() should return the same promise if one is in flight");
      await p1;
    });
  });

  describe("stale pool revalidation (issue #79)", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const LOCATION = { lat: 1, lon: 2 };
    const settings = { postalcode: "12345", location: LOCATION };
    const cardsFor = (ids) =>
      ids.map((id) => ({ id, name: `Cat${id}`, imageUrl: `https://image.org/${id}.jpg` }));
    const poolCache = (overrides = {}) => ({
      cards: cardsFor(["1", "2", "3"]),
      fetchedAt: Date.now() - 8 * DAY,
      location: LOCATION,
      page: 3,
      radiusMiles: 25,
      seenIds: [],
      ...overrides
    });

    let store;
    let calls; // { validate: [ids...], nearby: [body...] }
    let availability; // ids the mocked server reports as still available, or a function/throwing behavior
    let nearbyResponse;

    beforeEach(() => {
      Object.defineProperty(window.navigator, "onLine", { value: true, configurable: true });
      store = { settings };
      calls = { validate: [], nearby: [] };
      availability = () => []; // set per test
      nearbyResponse = { cards: cardsFor(["fresh1", "fresh2"]), radiusMiles: 25 };
      window.chrome.storage.local.get = async (keys) =>
        Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((key) => [key, store[key]]));
      window.chrome.storage.local.set = async (value) => {
        Object.assign(store, value);
      };
      window.fetch = async (url, options) => {
        const body = JSON.parse(options.body);
        if (url.endsWith("/api/validate-cats")) {
          calls.validate.push(body.ids);
          const result = await availability(body.ids);
          return result;
        }
        calls.nearby.push(body);
        return { ok: true, json: async () => nearbyResponse };
      };
    });

    const serverSays = (availableIds) => async () => ({
      ok: true,
      json: async () => ({ availableIds })
    });
    const shownName = () => document.querySelector("#card h1")?.textContent;
    const silenceConsoleError = async (fn) => {
      const original = console.error;
      console.error = () => {};
      try {
        await fn();
      } finally {
        console.error = original;
      }
    };

    describe("when it runs", () => {
      it("does not validate a pool that was fetched within the last 3 days", async () => {
        store.feedCache = poolCache({ fetchedAt: Date.now() - 3 * DAY + 60_000 });

        await window.start();

        assert.equal(calls.validate.length, 0);
        assert.equal(calls.nearby.length, 0);
        assert.ok(["Cat1", "Cat2", "Cat3"].includes(shownName()));
      });

      it("validates a pool whose fetchedAt is 3 or more days old and has no validatedAt (a cache from before this field existed)", async () => {
        store.feedCache = poolCache({ fetchedAt: Date.now() - 3 * DAY - 1000 });
        availability = serverSays(["1", "2", "3"]);

        await window.start();

        assert.equal(calls.validate.length, 1);
      });

      it("goes by validatedAt when it is set, even though fetchedAt is much older", async () => {
        store.feedCache = poolCache({
          fetchedAt: Date.now() - 30 * DAY,
          validatedAt: Date.now() - 1 * DAY
        });

        await window.start();

        assert.equal(calls.validate.length, 0, "validated yesterday, so nothing to do");
      });

      it("validates when validatedAt is old even though fetchedAt is recent (kept-unseen cards carried across a refresh)", async () => {
        store.feedCache = poolCache({
          fetchedAt: Date.now() - 1 * DAY,
          validatedAt: Date.now() - 9 * DAY
        });
        availability = serverSays(["1", "2", "3"]);

        await window.start();

        assert.equal(calls.validate.length, 1);
      });

      it("does nothing when the cache carries no usable timestamp at all", async () => {
        store.feedCache = poolCache({ fetchedAt: undefined });

        await window.start();

        assert.equal(calls.validate.length, 0);
      });

      it("does nothing when there is no cache, or an empty one", async () => {
        store.feedCache = null;
        await window.start();
        store.feedCache = poolCache({ cards: [] });
        await window.start();

        assert.equal(calls.validate.length, 0);
      });

      it("skips validation while offline, without recording a failure cooldown", async () => {
        Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
        store.feedCache = poolCache();

        await window.start();

        assert.equal(calls.validate.length, 0);
        assert.equal(store.feedCache.validationRetryAfter, undefined);
        assert.ok(["Cat1", "Cat2", "Cat3"].includes(shownName()), "the cache is still served");
      });
    });

    describe("what it does to the pool", () => {
      it("sends every cached id in one request and keeps only the ids still available, in their original order", async () => {
        store.feedCache = poolCache({ cards: cardsFor(["1", "2", "3", "4", "5"]) });
        availability = serverSays(["5", "3", "1"]); // response order is irrelevant

        await window.start();

        assert.deepEqual(calls.validate, [["1", "2", "3", "4", "5"]]);
        assert.deepEqual(
          store.feedCache.cards.map((c) => c.id),
          ["1", "3", "5"]
        );
      });

      it("never shows a card that was found to be gone", async () => {
        store.feedCache = poolCache({ cards: cardsFor(["dead1", "dead2", "alive"]) });
        availability = serverSays(["alive"]);

        await window.start();

        assert.equal(shownName(), "Catalive");
      });

      it("keeps every still-available unseen card, and drops gone cards from seenIds too so the seen-ratio math stays honest", async () => {
        store.feedCache = poolCache({
          cards: cardsFor(["1", "2", "3", "4", "5", "6"]),
          seenIds: ["1", "2"] // 1 alive+seen, 2 dead+seen; 3-6 unseen (4 dead)
        });
        availability = serverSays(["1", "3", "5", "6"]);

        await window.start();

        // start() then serves one card from the pruned pool and marks it seen.
        const ids = store.feedCache.cards.map((c) => c.id);
        assert.deepEqual(ids, ["1", "3", "5", "6"]);
        assert.ok(
          !store.feedCache.seenIds.includes("2"),
          "the dead-but-seen id must not linger as a phantom"
        );
        assert.ok(!store.feedCache.seenIds.includes("4"));
        assert.ok(store.feedCache.seenIds.includes("1"), "a still-available seen card stays seen");
        assert.ok(store.feedCache.seenIds.every((id) => ids.includes(id)));
      });

      it("stamps validatedAt with now and leaves page, location, radius and fetchedAt exactly as they were", async () => {
        const before = poolCache({ page: 4, radiusMiles: 75 });
        store.feedCache = before;
        availability = serverSays(["1", "2", "3"]);

        const start = Date.now();
        await window.start();

        assert.ok(
          store.feedCache.validatedAt >= start && store.feedCache.validatedAt <= Date.now()
        );
        assert.equal(store.feedCache.page, 4, "validation must never advance pagination");
        assert.equal(store.feedCache.radiusMiles, 75);
        assert.equal(store.feedCache.fetchedAt, before.fetchedAt);
        assert.deepEqual(store.feedCache.location, LOCATION);
      });

      it("does not fetch a new page when validation alone is enough", async () => {
        store.feedCache = poolCache();
        availability = serverSays(["1", "2"]);

        await window.start();

        assert.equal(
          calls.nearby.length,
          0,
          "plenty unseen and survivors left: no search, no radius escalation"
        );
      });

      it("does not validate again on the next tab once it has just run", async () => {
        store.feedCache = poolCache();
        availability = serverSays(["1", "2", "3"]);

        await window.start();
        await window.start();

        assert.equal(calls.validate.length, 1);
      });

      it("splits a pool larger than 100 ids into 100-id requests and keeps survivors from every chunk", async () => {
        const ids = Array.from({ length: 150 }, (_, i) => String(i + 1));
        store.feedCache = poolCache({ cards: cardsFor(ids) });
        availability = (asked) => ({
          ok: true,
          json: async () => ({ availableIds: asked.filter((id) => Number(id) % 2 === 0) })
        });

        await window.start();

        assert.deepEqual(
          calls.validate.map((chunk) => chunk.length),
          [100, 50]
        );
        assert.deepEqual(calls.validate.flat(), ids);
        assert.equal(store.feedCache.cards.length, 75);
        assert.ok(store.feedCache.cards.every((c) => Number(c.id) % 2 === 0));
      });

      it("leaves alone a card another tab added while the request was in flight", async () => {
        store.feedCache = poolCache({ cards: cardsFor(["1", "2"]) });
        availability = async () => {
          // Another tab refreshes the cache while this one waits on the server.
          store.feedCache = {
            ...store.feedCache,
            cards: [...store.feedCache.cards, ...cardsFor(["from-other-tab"])]
          };
          return { ok: true, json: async () => ({ availableIds: ["1"] }) };
        };

        await window.start();

        assert.deepEqual(store.feedCache.cards.map((c) => c.id).sort(), ["1", "from-other-tab"]);
      });

      it("deduplicates ids it asks about", async () => {
        store.feedCache = poolCache({
          cards: [...cardsFor(["1"]), ...cardsFor(["1"]), ...cardsFor(["2"])]
        });
        availability = serverSays(["1", "2"]);

        await window.start();

        assert.deepEqual(calls.validate, [["1", "2"]]);
      });
    });

    describe("interaction with the normal refresh", () => {
      it("still refreshes afterwards if pruning pushes the seen ratio over the threshold, and advances the page normally", async () => {
        store.feedCache = poolCache({
          cards: cardsFor(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]),
          seenIds: ["1", "2", "3", "4", "5", "6"], // 60% seen: no refresh on its own
          page: 2
        });
        availability = serverSays(["1", "2", "3", "4", "5", "6"]); // 7-10 (all unseen) are gone -> 100% seen

        await window.start();

        assert.equal(calls.validate.length, 1);
        assert.equal(calls.nearby.length, 1);
        assert.equal(calls.nearby[0].page, 3, "an ordinary top-up refresh: page + 1");
      });

      it("carries validatedAt forward on a refresh that keeps unseen cards, so their age is not hidden", async () => {
        const validatedAt = Date.now() - 3 * DAY;
        store.feedCache = poolCache({
          fetchedAt: Date.now() - 3 * DAY,
          validatedAt,
          cards: cardsFor(["1", "2", "3"]),
          seenIds: ["1", "2"]
        });

        await window.refresh(LOCATION);

        assert.equal(store.feedCache.validatedAt, validatedAt);
        assert.ok(store.feedCache.fetchedAt > validatedAt);
        assert.ok(
          store.feedCache.cards.some((c) => c.id === "3"),
          "the unseen card was kept"
        );
      });

      it("falls back to fetchedAt as the carried-forward validatedAt for a pre-existing cache", async () => {
        const fetchedAt = Date.now() - 3 * DAY;
        store.feedCache = poolCache({ fetchedAt, cards: cardsFor(["1", "2"]), seenIds: ["1"] });

        await window.refresh(LOCATION);

        assert.equal(store.feedCache.validatedAt, fetchedAt);
      });

      it("resets validatedAt to now when a refresh keeps nothing from the old pool", async () => {
        store.feedCache = poolCache({
          validatedAt: Date.now() - 20 * DAY,
          cards: cardsFor(["1", "2"]),
          seenIds: ["1", "2"]
        });

        const start = Date.now();
        await window.refresh(LOCATION);

        assert.ok(store.feedCache.validatedAt >= start);
        assert.deepEqual(store.feedCache.cards.map((c) => c.id).sort(), ["fresh1", "fresh2"]);
      });

      it("resets validatedAt for a brand-new location, and drops any failure cooldown with the rest of the old cache", async () => {
        store.feedCache = poolCache({
          location: { lat: 9, lon: 9 },
          validatedAt: Date.now() - 20 * DAY,
          validationRetryAfter: Date.now() + DAY
        });

        const start = Date.now();
        await window.refresh(LOCATION);

        assert.ok(store.feedCache.validatedAt >= start);
        assert.equal(store.feedCache.validationRetryAfter, undefined);
      });
    });

    describe("when every cached card is gone", () => {
      it("refreshes from page 1 with nothing kept, and never shows a dead card", async () => {
        store.feedCache = poolCache({ page: 6, seenIds: ["1"] });
        availability = serverSays([]);
        const shown = [];
        const observer = new window.MutationObserver(() => {
          const n = shownName();
          if (n) shown.push(n);
        });
        observer.observe(document.getElementById("card"), { childList: true, subtree: true });

        await window.start();
        observer.disconnect();

        assert.equal(calls.nearby.length, 1);
        assert.equal(
          calls.nearby[0].page,
          1,
          "a dead pool restarts pagination instead of walking further out"
        );
        assert.deepEqual(store.feedCache.cards.map((c) => c.id).sort(), ["fresh1", "fresh2"]);
        assert.equal(store.feedCache.page, 1);
        assert.ok(["Catfresh1", "Catfresh2"].includes(shownName()));
        assert.ok(
          shown.every((name) => name.startsWith("Catfresh")),
          `only fresh cats were ever shown, saw: ${shown}`
        );
      });

      it("leaves the old cache untouched, and shows the failure notice rather than a dead card, if that refresh fails", async () => {
        const before = poolCache();
        store.feedCache = before;
        availability = serverSays([]);
        window.fetch = async (url, options) => {
          if (url.endsWith("/api/validate-cats")) return serverSays([])();
          calls.nearby.push(JSON.parse(options.body));
          return {
            ok: false,
            json: async () => ({ error: "Unable to refresh nearby cats right now." })
          };
        };

        await silenceConsoleError(() => window.start());

        assert.deepEqual(
          store.feedCache,
          before,
          "nothing was written, so the cache is exactly as it was"
        );
        assert.equal(document.getElementById("card").hidden, true);
        assert.ok(document.getElementById("notice").textContent.length > 0);
      });

      it("refresh({ discardPool }) ignores the prior pool entirely, even for the same location", async () => {
        store.feedCache = poolCache({ cards: cardsFor(["1", "2", "3"]), seenIds: ["1"] });

        await window.refresh(LOCATION, "from you", { discardPool: true });

        assert.equal(calls.nearby[0].page, 1);
        assert.deepEqual(
          store.feedCache.cards.map((c) => c.id).sort(),
          ["fresh1", "fresh2"],
          "unseen 2 and 3 were not kept"
        );
      });
    });

    describe("when validation fails", () => {
      const cacheBefore = () => poolCache();

      it("serves the cache as usual after a server error, and records a 1 hour cooldown", async () => {
        store.feedCache = cacheBefore();
        availability = async () => ({
          ok: false,
          json: async () => ({ error: "Unable to refresh nearby cats right now." })
        });

        const start = Date.now();
        await silenceConsoleError(() => window.start());

        assert.ok(["Cat1", "Cat2", "Cat3"].includes(shownName()));
        assert.equal(store.feedCache.cards.length, 3, "nothing was dropped");
        assert.ok(store.feedCache.validationRetryAfter >= start + 60 * 60 * 1000 - 1000);
        assert.equal(
          store.feedCache.validatedAt,
          undefined,
          "a failed check must not count as a validation"
        );
        assert.equal(
          document.getElementById("notice").textContent,
          "",
          "a background check failing is not the user's problem"
        );
        assert.equal(calls.nearby.length, 0);
      });

      it("serves the cache when the request throws (network error or timeout)", async () => {
        store.feedCache = cacheBefore();
        availability = async () => {
          throw new Error("network down");
        };

        await silenceConsoleError(() => window.start());

        assert.ok(["Cat1", "Cat2", "Cat3"].includes(shownName()));
        assert.equal(store.feedCache.cards.length, 3);
        assert.ok(store.feedCache.validationRetryAfter > Date.now());
      });

      it("serves the cache when an old server answers 404 (extension updated before the server)", async () => {
        store.feedCache = cacheBefore();
        availability = async () => ({
          ok: false,
          status: 404,
          json: async () => ({ error: "Not found" })
        });

        await silenceConsoleError(() => window.start());

        assert.ok(["Cat1", "Cat2", "Cat3"].includes(shownName()));
        assert.equal(store.feedCache.cards.length, 3);
      });

      it('treats a malformed success body as a failure, never as "everything is gone"', async () => {
        for (const body of [{}, { availableIds: "nope" }, { availableIds: null }]) {
          store.feedCache = cacheBefore();
          availability = async () => ({ ok: true, json: async () => body });

          await silenceConsoleError(() => window.start());

          assert.equal(
            store.feedCache.cards.length,
            3,
            `body ${JSON.stringify(body)} must not empty the pool`
          );
          assert.equal(calls.nearby.length, 0);
        }
      });

      it("does not retry on the next tab within the cooldown, then does once it has passed", async () => {
        store.feedCache = cacheBefore();
        availability = async () => {
          throw new Error("network down");
        };
        await silenceConsoleError(() => window.start());
        assert.equal(calls.validate.length, 1);

        await window.start();
        assert.equal(calls.validate.length, 1, "still cooling down");

        store.feedCache = { ...store.feedCache, validationRetryAfter: Date.now() - 1000 };
        availability = serverSays(["1", "2", "3"]);
        await window.start();
        assert.equal(calls.validate.length, 2, "cooldown over");
        assert.equal(
          store.feedCache.validationRetryAfter,
          undefined,
          "a success clears the cooldown"
        );
        assert.ok(store.feedCache.validatedAt);
      });

      it("gives up after the first failed chunk and prunes nothing, even if an earlier chunk succeeded", async () => {
        const ids = Array.from({ length: 150 }, (_, i) => String(i + 1));
        store.feedCache = poolCache({ cards: cardsFor(ids) });
        let chunkNumber = 0;
        availability = async () => {
          chunkNumber++;
          if (chunkNumber === 2) throw new Error("second chunk failed");
          return { ok: true, json: async () => ({ availableIds: [] }) };
        };

        await silenceConsoleError(() => window.start());

        assert.equal(store.feedCache.cards.length, 150, "a partial answer must never prune");
      });

      it("still starts even if recording the cooldown itself fails", async () => {
        store.feedCache = cacheBefore();
        availability = async () => {
          throw new Error("network down");
        };
        const realSet = window.chrome.storage.local.set;
        window.chrome.storage.local.set = async (value) => {
          if (value.feedCache && value.feedCache.validationRetryAfter) throw new Error("quota");
          return realSet(value);
        };

        await silenceConsoleError(() => window.start());

        assert.ok(["Cat1", "Cat2", "Cat3"].includes(shownName()));
      });
    });
  });

  describe("explore another area", () => {
    beforeEach(() => {
      window.chrome.storage.local.get = async () => ({
        settings: { postalcode: "12345", location: { lat: 1, lon: 2 } },
        feedCache: {
          cards: [{ id: "home-1", name: "HomeCat" }],
          fetchedAt: Date.now(), // fresh — a return trip shouldn't need a new fetch
          location: { postalcode: "12345" },
          page: 1,
          seenIds: []
        }
      });
    });

    it("fetches a random location at page 1 and shows the explore banner", async () => {
      let fetchedBody;
      window.fetch = async (url, opts) => {
        fetchedBody = JSON.parse(opts.body);
        return {
          ok: true,
          json: async () => ({ cards: [{ id: "explore-1", name: "ExploreCat" }], radiusMiles: 25 })
        };
      };

      document.getElementById("explore").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(fetchedBody.page, 1);
      assert.ok(
        Number.isFinite(fetchedBody.location.lat) &&
          fetchedBody.location.lat >= -90 &&
          fetchedBody.location.lat <= 90
      );
      assert.ok(
        Number.isFinite(fetchedBody.location.lon) &&
          fetchedBody.location.lon >= -180 &&
          fetchedBody.location.lon <= 180
      );

      const card = document.getElementById("card");
      assert.equal(card.querySelector("h1").textContent, "ExploreCat");

      const banner = document.getElementById("explore-banner");
      assert.equal(banner.hidden, false);
      assert.ok(document.getElementById("explore-label").textContent.length > 0);
    });

    it("never writes to settings while exploring, so the saved location is untouched", async () => {
      let settingsWrites = 0;
      window.chrome.storage.local.set = async (val) => {
        if (val.settings) settingsWrites++;
      };
      window.fetch = async () => ({
        ok: true,
        json: async () => ({ cards: [{ id: "explore-1", name: "ExploreCat" }], radiusMiles: 25 })
      });

      document.getElementById("explore").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(settingsWrites, 0);
    });

    it('never writes to feedCache while exploring, so "back to my area" restores the original cached feed without a new fetch', async () => {
      let feedCacheWrites = 0;
      window.chrome.storage.local.set = async (val) => {
        if (val.feedCache) feedCacheWrites++;
      };
      window.fetch = async () => ({
        ok: true,
        json: async () => ({ cards: [{ id: "explore-1", name: "ExploreCat" }], radiusMiles: 25 })
      });

      document.getElementById("explore").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(feedCacheWrites, 0, "exploring must not write to the feedCache storage key");
      const exploreCard = document.getElementById("card");
      assert.equal(exploreCard.querySelector("h1").textContent, "ExploreCat");

      let fetchCalledAgain = false;
      window.fetch = async () => {
        fetchCalledAgain = true;
        return { ok: true, json: async () => ({ cards: [], radiusMiles: 0 }) };
      };

      document.getElementById("back-to-my-area").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(
        fetchCalledAgain,
        false,
        "a fresh home cache should not need a new fetch when returning from explore"
      );
      assert.equal(document.getElementById("explore-banner").hidden, true);
      assert.equal(document.getElementById("card").querySelector("h1").textContent, "HomeCat");
    });

    it("shows a friendly notice and hides the banner when the explored area has no cats", async () => {
      window.fetch = async () => ({
        ok: true,
        json: async () => ({ cards: [], radiusMiles: 100 })
      });

      document.getElementById("explore").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(document.getElementById("explore-banner").hidden, true);
      assert.ok(document.getElementById("notice").textContent.includes("No available cats"));
    });

    it("logs and shows a notice when the explore fetch fails", async () => {
      window.fetch = async () => ({ ok: false, json: async () => ({ error: "Server error" }) });
      const loggedErrors = [];
      window.console.error = (...args) => {
        loggedErrors.push(args);
      };

      document.getElementById("explore").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(document.getElementById("explore-banner").hidden, true);
      assert.equal(loggedErrors.length, 1);
      assert.equal(loggedErrors[0][0], "[tabby]");
      assert.ok(document.getElementById("notice").textContent.length > 0);
    });

    it("shows an offline-specific notice when the explore fetch fails while offline", async () => {
      Object.defineProperty(window.navigator, "onLine", { value: false, configurable: true });
      window.fetch = async () => {
        throw new TypeError("Failed to fetch");
      };
      window.console.error = () => {};

      document.getElementById("explore").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      const noticeText = document.getElementById("notice").textContent;
      assert.ok(
        noticeText.includes("offline"),
        `expected an offline-specific notice, got: ${noticeText}`
      );
    });

    it("shows the distance relative to the explored city, not the user, while exploring", async () => {
      window.fetch = async () => ({
        ok: true,
        json: async () => ({
          cards: [{ id: "explore-1", name: "ExploreCat", distanceMiles: 3.14 }],
          radiusMiles: 25
        })
      });

      document.getElementById("explore").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      const distanceText = document.querySelector(".distance").textContent;
      const label = document.getElementById("explore-label").textContent;
      assert.equal(distanceText, `3.1 mi away from ${label}`);
    });

    it('"Show another cat" cycles through the already-fetched batch without a new fetch', async () => {
      let fetchCalls = 0;
      window.fetch = async () => {
        fetchCalls++;
        return {
          ok: true,
          json: async () => ({
            cards: [
              { id: "e1", name: "ExploreCatOne" },
              { id: "e2", name: "ExploreCatTwo" }
            ],
            radiusMiles: 25
          })
        };
      };

      document.getElementById("explore").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(fetchCalls, 1);

      const firstName = document.getElementById("card").querySelector("h1").textContent;
      assert.ok(["ExploreCatOne", "ExploreCatTwo"].includes(firstName));

      document.getElementById("show-another-explore-cat").dispatchEvent(new window.Event("click"));

      const secondName = document.getElementById("card").querySelector("h1").textContent;
      assert.ok(["ExploreCatOne", "ExploreCatTwo"].includes(secondName));
      assert.notEqual(
        firstName,
        secondName,
        "the second card should be the other unseen cat in the batch"
      );
      assert.equal(fetchCalls, 1, "cycling to another explored cat must not trigger a new fetch");
      assert.equal(document.getElementById("explore-banner").hidden, false);
    });

    it('"Back to my area" clears the explore batch so "Show another cat" is a no-op afterward', async () => {
      window.fetch = async () => ({
        ok: true,
        json: async () => ({ cards: [{ id: "explore-1", name: "ExploreCat" }], radiusMiles: 25 })
      });

      document.getElementById("explore").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      document.getElementById("back-to-my-area").dispatchEvent(new window.Event("click"));
      await new Promise((r) => setTimeout(r, 10));

      document.getElementById("show-another-explore-cat").dispatchEvent(new window.Event("click"));
      assert.equal(document.getElementById("card").querySelector("h1").textContent, "HomeCat");
    });
  });

  describe("header brand + tagline (#25)", () => {
    it("wordmark and tagline share a .brand container in the header, not the footer", () => {
      const brand = document.querySelector("header .brand");
      assert.ok(brand, ".brand must be a direct part of the header");
      assert.equal(brand.querySelector(".wordmark").textContent, "Tabby");
      assert.equal(brand.querySelector(".tagline").textContent, "One cat at a time.");
      assert.ok(
        !document.querySelector(".footer .tagline"),
        "the tagline must not still be duplicated in the footer"
      );
    });
  });
});
