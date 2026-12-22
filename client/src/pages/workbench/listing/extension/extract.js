// Chrome 会单独序列化这个函数并注入商品页。所有依赖都限定在函数内。
async function extractProduct(asin, origin) {
  const find = (selector) => document.querySelector(selector);
  const clean = (value) => (value || "").replace(/\s+/g, " ").trim();
  const text = (selector) => {
    const node = find(selector);
    return clean(node?.innerText || node?.textContent);
  };
  const titleSelector = "#productTitle, #title_feature_div h1";
  const challenge = () => {
    if (/\/errors\/validateCaptcha/i.test(location.pathname)
        || find('#captchacharacters, form[action*="validateCaptcha" i], #challenge-container')
        || /^Robot Check$/i.test(document.title.trim())) {
      return { ok: false, keepOpen: true, error: "Amazon 要求验证，请在保留的标签页完成验证后重试。" };
    }
    if (/^\/ap\/(?:signin|cvf|mfa)/i.test(location.pathname)
        || find('#authportal-main-section, form[name="signIn"], #ap_signin_form')) {
      return { ok: false, keepOpen: true, error: "Amazon 要求登录，请在保留的标签页登录后重试。" };
    }
    return null;
  };
  if (location.origin !== origin) return { ok: false, error: "商品页跳到了其他站点，请核对站点。" };
  const blocked = challenge();
  if (blocked) return blocked;

  // 标签页加载完成后，部分站点仍在挂载商品组件。只等这一轮，之后重新检查页面身份。
  if (!text(titleSelector) || !find("#landingImage, #imgBlkFront, #feature-bullets li")) {
    await new Promise((resolve) => setTimeout(resolve, 2200));
  }
  const interrupted = challenge();
  if (interrupted) return interrupted;
  const pathAsin = location.pathname.match(/\/(?:dp|gp\/product)\/([a-z0-9]{10})(?:\/|$)/i)?.[1];
  if (!/^[A-Z0-9]{10}$/.test(asin) || pathAsin?.toUpperCase() !== asin) {
    return { ok: false, error: "实际打开的商品地址与输入的 ASIN 不符，请核对站点和 ASIN。" };
  }
  // 变体切换后网址可能仍是原 ASIN。只查主商品的购买表单，不采纳推荐位或父体编号。
  const current = '#ASIN, #addToCart input[name="ASIN"], #buyNow input[name="ASIN"], #dp[data-asin], #ppd[data-asin]';
  for (const node of document.querySelectorAll(current)) {
    const selected = clean(node.value || node.dataset.asin).toUpperCase();
    if (selected && selected !== asin) {
      return { ok: false, error: "Amazon 当前选中的变体与输入的 ASIN 不符，请使用该变体的 ASIN。" };
    }
  }
  const title = text(titleSelector).slice(0, 1000);
  if (!title) return { ok: false, error: "未找到商品标题，请核对商品是否在该站点上架。" };

  const bullets = [];
  for (const li of document.querySelectorAll("#feature-bullets li, #featurebullets_feature_div li")) {
    if (li.closest(".aok-hidden, [hidden], #replacementPartsFitmentBullet")) continue;
    const point = clean(li.innerText || li.textContent).slice(0, 3000);
    if (point && !bullets.includes(point)) bullets.push(point);
    if (bullets.length === 5) break;
  }

  // 缩略图和原图共享媒体编号。每个画廊位置只取一张，不遍历其他变体或推荐区。
  const images = [];
  const seen = new Set();
  const media = /^https:\/\/(m\.media-amazon\.com|images-(?:na|eu|fe)\.ssl-images-amazon\.com)\/images\/I\/((?:[a-z0-9+_-]|%2b)+)(?:\._[^/?#]*)?\.(jpe?g|png|webp)(?:[?#].*)?$/i;
  const gallery = "#landingImage, #imgBlkFront, #ebooksImgBlkFront, #altImages img, #imageBlockThumbs img";
  const main = find("#landingImage, #imgBlkFront, #ebooksImgBlkFront");
  for (const img of [main, ...document.querySelectorAll(gallery)]) {
    if (!img || img.closest(".videoThumbnail, .video-thumbnail, .video, .spinThumbnail, [data-video-id]")) continue;
    const candidates = [img.dataset.oldHires, img.currentSrc, img.src, img.dataset.src];
    if (img.dataset.aDynamicImage) {
      try { candidates.push(...Object.keys(JSON.parse(img.dataset.aDynamicImage))); }
      catch { /* 部分占位图没有合法的尺寸表。 */ }
    }
    const match = candidates.map((url) => media.exec(url)).find(Boolean);
    if (!match || match[2].length > 256) continue;
    const key = match[2].replace(/%2b/gi, "+");
    if (seen.has(key)) continue;
    seen.add(key);
    images.push("https://" + match[1].toLowerCase() + "/images/I/" + match[2] + "." + match[3].toLowerCase());
    if (images.length === 7) break;
  }

  const brand = text("#productOverview_feature_div .po-brand td:last-child")
    || text("#bylineInfo").replace(/^Visit the (.+) Store$|^Brand:\s*/i, "$1");
  const price = text("#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen")
    || text("#corePrice_feature_div .a-price:not(.a-text-price) .a-offscreen, #apex_desktop .priceToPay .a-offscreen")
    || text("#priceblock_dealprice, #priceblock_ourprice, #price_inside_buybox");
  const rating = clean(find("#acrPopover")?.title) || text("#acrPopover .a-icon-alt, #averageCustomerReviews .a-icon-alt");
  return {
    ok: true,
    detail: {
      asin, title, bullets, images,
      brand: brand.slice(0, 300),
      price: price.slice(0, 100),
      rating: rating.slice(0, 100),
      review_count: text("#acrCustomerReviewText").slice(0, 100),
      description: text("#productDescription, #bookDescription_feature_div").slice(0, 16000),
    },
  };
}
