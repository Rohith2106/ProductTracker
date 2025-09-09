const axios = require('axios');
const cheerio = require('cheerio');

// Common selectors for different e-commerce sites
const commonSelectors = [
  '.a-price.a-text-price .a-offscreen', // More specific Amazon selector
  '.a-price-whole',                     // Amazon integer part (needs fraction too)
  '.a-offscreen',                       // Amazon screen-reader price
  '[itemprop="price"]',
  '.price',
  '.product-price',
  '.current-price',
  '#priceblock_ourprice',     // Older Amazon
  '#priceblock_dealprice',    // Older Amazon deal
  '.priceInfo .price .value', // Example more specific
  '.a-price-range .a-offscreen',
  '.a-price .a-offscreen',
  '.a-price-symbol + .a-price-whole'
];

/**
 * Scrapes price from a given URL using multiple selectors
 * @param {string} url - The URL to scrape
 * @returns {Promise<{price: number, priceString: string, selector: string}>}
 */
async function scrapePrice(url) {
  console.log(`Scraping URL: ${url}`);
  
  try {
    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
        'Accept-Encoding': 'gzip, deflate',
        'Upgrade-Insecure-Requests': '1'
      },
      timeout: 10000
    });

    if (response.status !== 200) {
      throw new Error(`Bad status: ${response.status}`);
    }

    const $ = cheerio.load(response.data);

    // Try Amazon specific logic first for .a-price-whole
    const amazonPrice = tryAmazonPrice($);
    if (amazonPrice.price > 0) {
      console.log(`Found Amazon price: ${amazonPrice.price} using .a-price-whole`);
      return amazonPrice;
    }

    // Try general selectors
    for (const selector of commonSelectors) {
      const priceText = $(selector).first().text().trim();
      
      if (priceText) {
        const price = parsePriceString(priceText);
        if (price > 0) {
          console.log(`Found price: ${price} using selector: ${selector}`);
          return {
            price,
            priceString: priceText,
            selector
          };
        }
        console.log(`Failed to parse '${priceText}' from selector '${selector}'`);
      }

      // Check for content attribute if text is empty (e.g., <meta itemprop="price" content="29.99">)
      const contentVal = $(selector).first().attr('content');
      if (contentVal && contentVal.trim()) {
        const price = parsePriceString(contentVal.trim());
        if (price > 0) {
          console.log(`Found price: ${price} using selector: ${selector} (content attribute)`);
          return {
            price,
            priceString: contentVal.trim(),
            selector
          };
        }
      }
    }

    throw new Error('Could not find or parse price on page with known selectors');
  } catch (error) {
    console.error(`Error scraping ${url}:`, error.message);
    throw error;
  }
}

/**
 * Special handling for Amazon price format
 * @param {CheerioAPI} $ - Cheerio instance
 * @returns {Object} Price object with price, priceString, and selector
 */
function tryAmazonPrice($) {
  let amazonPriceText = '';
  
  $('.a-price-whole').each(function() {
    const wholePart = $(this).text().trim()
      .replace(/,/g, '') // Remove commas
      .replace(/\.$/, ''); // Remove trailing dot
    
    let fractionPart = '00';
    const fractionEl = $(this).siblings('.a-price-fraction').first();
    if (fractionEl.length > 0) {
      fractionPart = fractionEl.text().trim();
    }
    
    amazonPriceText = wholePart + '.' + fractionPart;
    return false; // Break after first match
  });

  if (amazonPriceText) {
    const price = parsePriceString(amazonPriceText);
    if (price > 0) {
      return {
        price,
        priceString: amazonPriceText,
        selector: '.a-price-whole (composite)'
      };
    }
  }

  return { price: 0, priceString: '', selector: '' };
}

/**
 * Scrapes price using a specific selector
 * @param {string} url - The URL to scrape
 * @param {string} selector - The CSS selector to use
 * @returns {Promise<number>} The parsed price
 */
async function scrapePriceWithSelector(url, selector) {
  try {
    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
        'Accept-Encoding': 'gzip, deflate',
        'Upgrade-Insecure-Requests': '1'
      },
      timeout: 10000
    });

    if (response.status !== 200) {
      throw new Error(`Bad status: ${response.status}`);
    }

    const $ = cheerio.load(response.data);

    // Special handling for Amazon composite selector
    if (selector === '.a-price-whole (composite)') {
      const amazonPrice = tryAmazonPrice($);
      if (amazonPrice.price > 0) {
        return amazonPrice.price;
      }
    }

    let priceText = '';
    const element = $(selector).first();
    
    if (element.length > 0) {
      priceText = element.text().trim();
      
      // Check for content attribute if text is empty
      if (!priceText) {
        const contentVal = element.attr('content');
        if (contentVal) {
          priceText = contentVal.trim();
        }
      }
    }

    if (!priceText) {
      throw new Error(`Could not find price with selector: ${selector}`);
    }

    return parsePriceString(priceText);
  } catch (error) {
    console.error(`Error scraping with selector ${selector}:`, error.message);
    throw error;
  }
}

/**
 * Parses a price string and returns a float value
 * @param {string} priceStr - The price string to parse
 * @returns {number} The parsed price as a float
 */
function parsePriceString(priceStr) {
  // Remove currency symbols, thousands separators, etc.
  let cleanedStr = priceStr
    .replace(/[$€£₹]/g, '') // Remove currency symbols
    .replace(/,/g, '') // Remove commas
    .replace(/\s/g, ''); // Remove spaces

  // Handle European number format (1.234,56 -> 1234.56)
  if ((cleanedStr.match(/\./g) || []).length > 1 && cleanedStr.includes(',')) {
    cleanedStr = cleanedStr.replace(/\./g, '').replace(',', '.');
  } else if (cleanedStr.includes(',') && !cleanedStr.includes('.')) {
    // Handle cases like "1,23" -> "1.23"
    const lastCommaIndex = cleanedStr.lastIndexOf(',');
    if (lastCommaIndex === cleanedStr.length - 3) {
      cleanedStr = cleanedStr.replace(',', '.');
    }
  }

  const price = parseFloat(cleanedStr);
  if (isNaN(price)) {
    throw new Error(`Could not parse '${priceStr}' (cleaned: '${cleanedStr}') as float`);
  }
  
  return price;
}

module.exports = {
  scrapePrice,
  scrapePriceWithSelector,
  parsePriceString
};
