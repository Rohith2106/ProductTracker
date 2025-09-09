const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');
const webpush = require('web-push');
require('dotenv').config();
const { scrapePrice } = require('./scraper/scraper');
const Tracker = require('./tracker/tracker');
const VAPID_KEYS = require('./vapid-keys');

// Configure web push with VAPID keys
webpush.setVapidDetails(
  process.env.VAPID_CONTACT || 'mailto:example@yourdomain.org', // This can be any email
  VAPID_KEYS.publicKey,
  VAPID_KEYS.privateKey
);

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Middleware
app.use(cors({
  origin: 'http://localhost:3000',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['*']
}));
app.use(express.json());

// In-memory storage (in production, use a database)
const clients = new Map();
const trackingItems = new Map();
const activeTrackers = new Map();

// Recent alert de-duplication for /api/check-price
const lastImmediateAlertByUrl = new Map(); // url -> { timestamp, price }
const IMMEDIATE_ALERT_COOLDOWN_MS = parseInt(process.env.IMMEDIATE_ALERT_COOLDOWN_MS || '60000', 10);

// WebSocket connection handling
wss.on('connection', (ws, req) => {
  console.log(`WebSocket connection attempt from ${req.socket.remoteAddress}`);
  
  const clientId = Date.now().toString();
  clients.set(clientId, ws);
  console.log(`WebSocket connection established successfully. Total clients: ${clients.size}`);

  ws.on('close', () => {
    clients.delete(clientId);
    console.log(`WebSocket client ${clientId} disconnected. Total clients: ${clients.size}`);
  });

  ws.on('error', (error) => {
    console.error(`WebSocket error for client ${clientId}:`, error);
    clients.delete(clientId);
  });
});

// Broadcast message to all connected WebSocket clients
function broadcastToClients(message) {
  const clientCount = clients.size;
  console.log(`Broadcasting to ${clientCount} connected clients`);
  
  clients.forEach((ws, clientId) => {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(message));
        console.log(`Message sent to client ${clientId} successfully`);
      } catch (error) {
        console.error(`Error sending message to client ${clientId}:`, error);
        clients.delete(clientId);
      }
    } else {
      clients.delete(clientId);
    }
  });
}

// API Routes

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'healthy' });
});

// Get VAPID public key endpoint
app.get('/api/vapid-public-key', (req, res) => {
  res.json({ 
    publicKey: VAPID_KEYS.publicKey 
  });
});

// Subscribe to push notifications endpoint
app.post('/api/subscribe', (req, res) => {
  try {
    const subscription = req.body;
    
    if (!subscription) {
      return res.status(400).json({
        success: false,
        message: 'Subscription object is required'
      });
    }
    
    // Store subscription (in production, store in database)
    // For now, we'll store it in memory
    if (!global.pushSubscriptions) {
      global.pushSubscriptions = new Set();
    }
    
    global.pushSubscriptions.add(JSON.stringify(subscription));
    
    console.log('📱 New push subscription added');
    console.log('📊 Total subscriptions:', global.pushSubscriptions.size);
    
    res.json({
      success: true,
      message: 'Subscription added successfully'
    });
  } catch (error) {
    console.error('Error in subscribe endpoint:', error.message);
    res.status(500).json({
      success: false,
      message: `Error adding subscription: ${error.message}`
    });
  }
});

// Check price endpoint with de-duplication
app.post('/api/check-price', async (req, res) => {
  try {
    const { url, targetPrice } = req.body;

    if (!url || !targetPrice || targetPrice <= 0) {
      return res.json({
        success: false,
        message: 'Invalid URL or target price'
      });
    }

    const result = await scrapePrice(url);
    const isBelowTarget = result.price <= targetPrice;

    const response = {
      currentPrice: result.price,
      targetPrice: targetPrice,
      isBelowTarget: isBelowTarget,
      priceString: result.priceString,
      success: true,
      message: 'Price check successful'
    };

    if (isBelowTarget) {
      const now = Date.now();
      const last = lastImmediateAlertByUrl.get(url);
      const withinCooldown = last && (now - last.timestamp) < IMMEDIATE_ALERT_COOLDOWN_MS;
      const samePrice = last && last.price === result.price;

      if (!withinCooldown && !samePrice) {
        const tempId = `check-${now}`;
        const alert = {
          id: tempId,
          url: url,
          currentPrice: result.price,
          targetPrice: targetPrice,
          priceString: result.priceString,
          timestamp: new Date().toISOString(),
          title: '🎯 Target Price Reached!',
          body: `Item price reached ₹${result.price} (target ₹${targetPrice}).`
        };
        broadcastToClients(alert);
        lastImmediateAlertByUrl.set(url, { timestamp: now, price: result.price });
      }
    }

    res.json(response);
  } catch (error) {
    console.error('Error in check-price:', error.message);
    res.json({
      success: false,
      message: `Unable to fetch price: ${error.message}`
    });
  }
});

// Track price endpoint
app.post('/api/track-price', async (req, res) => {
  try {
    const { url, targetPrice, id } = req.body;

    if (!url || !targetPrice || targetPrice <= 0 || !id) {
      return res.json({
        success: false,
        message: 'Invalid URL, target price, or ID'
      });
    }

    // First, try to scrape the price to get the working selector
    let selector = '.a-price-whole'; // Default selector
    try {
      const result = await scrapePrice(url);
      selector = result.selector;
    } catch (error) {
      console.log(`Could not determine selector for ${url}, using default: ${error.message}`);
    }

    // Create tracker instance with broadcast callback
    const tracker = new Tracker(id, url, selector, targetPrice, null, broadcastToClients);
    
    // Store tracking request
    trackingItems.set(id, { url, targetPrice, id, selector });
    activeTrackers.set(id, tracker);

    // Start monitoring
    tracker.startMonitoring(30000); // Check every 30 seconds

    res.json({
      success: true,
      message: 'Price tracking started',
      id: id
    });
  } catch (error) {
    console.error('Error in track-price:', error.message);
    res.json({
      success: false,
      message: `Error starting price tracking: ${error.message}`
    });
  }
});

// Untrack price endpoint
app.post('/api/untrack-price', (req, res) => {
  try {
    const { id } = req.body;

    if (!id) {
      return res.json({
        success: false,
        message: 'Invalid ID'
      });
    }

    // Stop and remove tracker
    const tracker = activeTrackers.get(id);
    if (tracker) {
      tracker.stopMonitoring();
      activeTrackers.delete(id);
    }

    // Remove from tracking items
    trackingItems.delete(id);

    res.json({
      success: true,
      message: 'Price tracking stopped'
    });
  } catch (error) {
    console.error('Error in untrack-price:', error.message);
    res.json({
      success: false,
      message: `Error stopping price tracking: ${error.message}`
    });
  }
});

// Get tracked items endpoint
app.get('/api/tracked-items', (req, res) => {
  try {
    const items = Array.from(trackingItems.values());
    res.json({
      success: true,
      items: items
    });
  } catch (error) {
    console.error('Error in get-tracked-items:', error.message);
    res.json({
      success: false,
      message: `Error getting tracked items: ${error.message}`
    });
  }
});

// Test notification endpoint (for debugging)
app.post('/api/test-notification', (req, res) => {
  try {
    const { message = 'Test notification' } = req.body;
    
    const testAlert = {
      id: 'test-' + Date.now(),
      url: 'https://example.com',
      currentPrice: 100,
      targetPrice: 150,
      priceString: '₹100',
      timestamp: new Date().toISOString(),
      title: '🧪 Test Notification',
      body: message
    };
    
    broadcastToClients(testAlert);
    console.log('🧪 Test notification sent');
    
    res.json({
      success: true,
      message: 'Test notification sent',
      clients: clients.size
    });
  } catch (error) {
    console.error('Error in test-notification:', error.message);
    res.json({
      success: false,
      message: `Error sending test notification: ${error.message}`
    });
  }
});

// Test system notification endpoint
app.post('/api/test-system-notification', (req, res) => {
  try {
    const notifier = require('node-notifier');
    const { title = 'Test System Notification', message = 'This is a test system notification!' } = req.body;
    
    notifier.notify({
      title: title,
      message: message,
      icon: 'https://www.amazon.in/favicon.ico',
      sound: true,
      wait: false,
      timeout: 10
    }, (err, response, metadata) => {
      if (err) {
        console.error('❌ System notification error:', err);
        res.json({
          success: false,
          message: `System notification error: ${err.message}`
        });
      } else {
        console.log('✅ System notification sent successfully!');
        res.json({
          success: true,
          message: 'System notification sent successfully!',
          response: response
        });
      }
    });
  } catch (error) {
    console.error('Error in test-system-notification:', error.message);
    res.json({
      success: false,
      message: `Error sending system notification: ${error.message}`
    });
  }
});

// Simulate price drop endpoint (for testing)
app.post('/api/simulate-price-drop', (req, res) => {
  try {
    const { id, newPrice } = req.body;
    
    if (!id) {
      return res.json({
        success: false,
        message: 'ID is required'
      });
    }
    
    const tracker = activeTrackers.get(id);
    if (!tracker) {
      return res.json({
        success: false,
        message: 'Tracker not found'
      });
    }
    
    // Simulate a price drop by temporarily changing the last price
    const originalPrice = tracker.lastPrice;
    tracker.lastPrice = newPrice || (tracker.thresholdPrice + 1000); // Set above target
    tracker.hasNotified = false; // Reset notification flag
    
    // Trigger a price check
    tracker.checkPrice();
    
    res.json({
      success: true,
      message: `Simulated price drop for tracker ${id}`,
      originalPrice: originalPrice,
      newPrice: tracker.lastPrice
    });
  } catch (error) {
    console.error('Error in simulate-price-drop:', error.message);
    res.json({
      success: false,
      message: `Error simulating price drop: ${error.message}`
    });
  }
});

// Enhanced price monitoring with WebSocket notifications
async function monitorPrices() {
  console.log('🚀 Starting price monitoring...');
  
  setInterval(async () => {
    const items = Array.from(trackingItems.entries());
    console.log(`📊 Monitoring ${items.length} items (${clients.size} WebSocket clients connected)`);
    
    for (const [id, item] of items) {
      try {
        const tracker = activeTrackers.get(id);
        if (tracker && tracker.isRunning) {
          // The tracker will handle its own price checking
          // We just need to check if it's still running
          continue;
        } else if (tracker && !tracker.isRunning) {
          // Tracker stopped, remove it
          activeTrackers.delete(id);
          trackingItems.delete(id);
          console.log(`🗑️ Removed stopped tracker: ${id}`);
        } else {
          // Tracker doesn't exist, remove from items
          trackingItems.delete(id);
          console.log(`🗑️ Removed orphaned tracking item: ${id}`);
        }
      } catch (error) {
        console.error(`❌ Error monitoring item ${id}:`, error.message);
      }
    }
  }, 10000); // Check every 30 seconds
}

// Start the server
const PORT = process.env.PORT || 8080;

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`WebSocket server running on ws://localhost:${PORT}/ws`);
  
  // Start price monitoring
  monitorPrices();
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('Shutting down server...');
  
  // Stop all active trackers
  activeTrackers.forEach((tracker) => {
    tracker.stopMonitoring();
  });
  
  // Close WebSocket connections
  clients.forEach((ws) => {
    ws.close();
  });
  
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});

module.exports = { app, server, wss };
