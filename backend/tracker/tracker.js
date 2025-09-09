const { scrapePrice, scrapePriceWithSelector } = require('../scraper/scraper');
const notifier = require('node-notifier');
const webpush = require('web-push');

class Tracker {
  constructor(id, url, selector, thresholdPrice, subscription = null, broadcastCallback = null) {
    this.id = id;
    this.url = url;
    this.selector = selector;
    this.thresholdPrice = thresholdPrice;
    this.subscription = subscription;
    this.broadcastCallback = broadcastCallback; // Callback to send WebSocket notifications
    this.lastPrice = 0;
    this.isRunning = false;
    this.intervalId = null;
    this.hasNotified = false; // Track if we've already sent notification for this target
  }

  /**
   * Starts monitoring the price at the specified interval
   * @param {number} intervalMs - Interval in milliseconds
   */
  startMonitoring(intervalMs = 30000) {
    if (this.isRunning) {
      console.log(`Tracker ${this.id} is already running`);
      return;
    }

    console.log(`Starting monitoring for ID ${this.id}, URL: ${this.url}, Threshold: ${this.thresholdPrice}`);
    this.isRunning = true;

    this.intervalId = setInterval(async () => {
      try {
        await this.checkPrice();
      } catch (error) {
        console.error(`Error in price check for ${this.id}:`, error.message);
      }
    }, intervalMs);
  }

  /**
   * Stops monitoring
   */
  stopMonitoring() {
    if (!this.isRunning) {
      console.log(`Tracker ${this.id} is not running`);
      return;
    }

    console.log(`Stopping monitoring for ID ${this.id}, URL: ${this.url}`);
    this.isRunning = false;
    
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  /**
   * Checks the current price and sends notification if threshold is met
   */
  async checkPrice() {
    console.log(`Checking price for ID ${this.id}, URL: ${this.url}`);
    
    let currentPrice;
    let newSelector = this.selector;

    try {
      // Try scraping with the initially successful selector first
      currentPrice = await scrapePriceWithSelector(this.url, this.selector);
    } catch (error) {
      console.log(`Error scraping (with specific selector) for ${this.url}: ${error.message}. Trying general scrape.`);
      
      // Fallback to general scrape if the specific selector fails
      try {
        const result = await scrapePrice(this.url);
        currentPrice = result.price;
        newSelector = result.selector;
        
        if (newSelector !== this.selector && newSelector) {
          console.log(`Selector for ${this.url} changed from '${this.selector}' to '${newSelector}'`);
          this.selector = newSelector; // Update the selector if a new one worked
        }
      } catch (fallbackError) {
        console.log(`Error during fallback general scrape for ${this.url}: ${fallbackError.message}`);
        return; // Skip this check
      }
    }

    console.log(`Current price for ${this.url}: ${currentPrice} (Last: ${this.lastPrice}, Threshold: ${this.thresholdPrice})`);

    if (currentPrice > 0) {
      // Check if price has reached or dropped below target
      if (currentPrice <= this.thresholdPrice && !this.hasNotified) {
        console.log(`🎯 TARGET PRICE REACHED for ${this.url}! Current: ₹${currentPrice}, Target: ₹${this.thresholdPrice}`);
        
        const title = `🎯 Target Price Reached! Now ₹${currentPrice}`;
        const body = `Item at ${this.truncateUrl(this.url, 40)} is now ₹${currentPrice} (Target: ₹${this.thresholdPrice})!`;
        
        await this.sendNotification(title, body);
        this.hasNotified = true; // Mark as notified to avoid spam
        
        // Stop tracking after first notification
        this.stopMonitoring();
        return;
      }
      // Check for significant price drops (even if above target)
      else if (currentPrice < this.lastPrice && this.lastPrice > 0 && (this.lastPrice - currentPrice) / this.lastPrice > 0.05) {
        console.log(`📉 PRICE DROP DETECTED for ${this.url}! New: ₹${currentPrice}, Previous: ₹${this.lastPrice}`);
        
        const title = `📉 Price Drop! Now ₹${currentPrice}`;
        const body = `Item at ${this.truncateUrl(this.url, 40)} dropped from ₹${this.lastPrice} to ₹${currentPrice}!`;
        
        await this.sendNotification(title, body);
        
        // Stop tracking after first notification
        this.stopMonitoring();
        return;
      }
      
      // Update last price for next comparison
      if (currentPrice !== this.lastPrice) {
        console.log(`Price for ${this.url} updated from ₹${this.lastPrice} to ₹${currentPrice}`);
        this.lastPrice = currentPrice;
      }
    }
  }

  /**
   * Sends notifications via system notification, WebSocket and push notification
   * @param {string} title - Notification title
   * @param {string} body - Notification body
   */
  async sendNotification(title, body) {
    // Send system notification (console with visual emphasis)
    console.log('\n' + '='.repeat(80));
    console.log(`🚨 PRICE ALERT: ${title}`);
    console.log(`📱 ${body}`);
    console.log(`🔗 URL: ${this.url}`);
    console.log(`⏰ Time: ${new Date().toLocaleString()}`);
    console.log('='.repeat(80) + '\n');

    // Send OS system notification
    try {
      notifier.notify({
        title: title,
        message: body,
        icon: 'https://www.amazon.in/favicon.ico', // Amazon icon
        sound: true,
        wait: false,
        timeout: 10,
        actions: ['Open URL', 'Dismiss'],
        reply: false
      }, (err, response, metadata) => {
        if (err) {
          console.error('❌ System notification error:', err);
        } else {
          console.log('✅ System notification sent successfully!');
          console.log('📱 Notification response:', response);
        }
      });
    } catch (error) {
      console.error('❌ Failed to send system notification:', error.message);
    }

    // Send WebSocket notification to all connected clients
    if (this.broadcastCallback) {
      const alert = {
        id: this.id,
        url: this.url,
        currentPrice: this.lastPrice,
        targetPrice: this.thresholdPrice,
        priceString: `₹${this.lastPrice}`,
        timestamp: new Date().toISOString(),
        title: title,
        body: body
      };
      
      this.broadcastCallback(alert);
      console.log(`📡 WebSocket notification sent for ${this.id}: ${title}`);
    } else {
      console.log(`⚠️ No WebSocket callback available for ${this.id}`);
    }

    // Send web push notifications to all subscribers
    this.sendWebPushNotifications(title, body);
  }

  /**
   * Send web push notifications to all subscribers
   * @param {string} title - Notification title
   * @param {string} body - Notification body
   */
  async sendWebPushNotifications(title, body) {
    if (!global.pushSubscriptions || global.pushSubscriptions.size === 0) {
      console.log('📱 No web push subscriptions available');
      return;
    }

    const payload = JSON.stringify({
      title: title,
      body: body,
      icon: 'https://www.amazon.in/favicon.ico',
      url: this.url,
      badge: 'https://www.amazon.in/favicon.ico',
      tag: this.id,
      requireInteraction: true,
      actions: [
        {
          action: 'open',
          title: 'Open Product',
          icon: 'https://www.amazon.in/favicon.ico'
        },
        {
          action: 'dismiss',
          title: 'Dismiss'
        }
      ]
    });

    const promises = [];
    const invalidSubscriptions = [];

    global.pushSubscriptions.forEach((subscriptionStr) => {
      try {
        const subscription = JSON.parse(subscriptionStr);
        const promise = webpush.sendNotification(subscription, payload)
          .then(() => {
            console.log('✅ Web push notification sent successfully');
          })
          .catch((error) => {
            console.error('❌ Web push notification failed:', error.message);
            
            // Remove invalid subscriptions
            if (error.statusCode === 410 || error.statusCode === 404) {
              invalidSubscriptions.push(subscriptionStr);
            }
          });
        
        promises.push(promise);
      } catch (error) {
        console.error('❌ Error parsing subscription:', error.message);
        invalidSubscriptions.push(subscriptionStr);
      }
    });

    // Wait for all notifications to be sent
    await Promise.allSettled(promises);

    // Remove invalid subscriptions
    invalidSubscriptions.forEach(sub => {
      global.pushSubscriptions.delete(sub);
    });

    if (invalidSubscriptions.length > 0) {
      console.log(`🗑️ Removed ${invalidSubscriptions.length} invalid subscriptions`);
      console.log(`📊 Remaining subscriptions: ${global.pushSubscriptions.size}`);
    }
  }

  /**
   * Helper to make URLs shorter for notifications
   * @param {string} urlStr - The URL to truncate
   * @param {number} maxLen - Maximum length
   * @returns {string} Truncated URL
   */
  truncateUrl(urlStr, maxLen) {
    if (urlStr.length <= maxLen) {
      return urlStr;
    }
    return urlStr.substring(0, maxLen - 3) + '...';
  }

  /**
   * Gets the current status of the tracker
   * @returns {Object} Tracker status
   */
  getStatus() {
    return {
      id: this.id,
      url: this.url,
      selector: this.selector,
      thresholdPrice: this.thresholdPrice,
      lastPrice: this.lastPrice,
      isRunning: this.isRunning
    };
  }
}

module.exports = Tracker;
