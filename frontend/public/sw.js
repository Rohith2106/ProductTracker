// Service Worker for Push Notifications
const CACHE_NAME = 'price-tracker-v1';

// Install event
self.addEventListener('install', (event) => {
  console.log('Service Worker installing...');
  self.skipWaiting();
});

// Activate event
self.addEventListener('activate', (event) => {
  console.log('Service Worker activating...');
  event.waitUntil(self.clients.claim());
});

// Push event - handle incoming push notifications
self.addEventListener('push', (event) => {
  console.log('Push notification received:', event);
  
  let notificationData = {
    title: 'Price Alert!',
    body: 'A product price has dropped!',
    icon: 'https://www.amazon.in/favicon.ico',
    badge: 'https://www.amazon.in/favicon.ico',
    tag: 'price-alert',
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
  };

  // Parse push data if available
  if (event.data) {
    try {
      const data = event.data.json();
      notificationData = {
        ...notificationData,
        ...data,
        data: data // Store full data for click handler
      };
    } catch (error) {
      console.error('Error parsing push data:', error);
    }
  }

  event.waitUntil(
    self.registration.showNotification(notificationData.title, notificationData)
  );
});

// Notification click event
self.addEventListener('notificationclick', (event) => {
  console.log('Notification clicked:', event);
  
  event.notification.close();

  if (event.action === 'open' || !event.action) {
    // Open the product URL
    const url = event.notification.data?.url;
    if (url) {
      event.waitUntil(
        clients.openWindow(url)
      );
    } else {
      // Open the main app
      event.waitUntil(
        clients.openWindow('/')
      );
    }
  }
});

// Background sync (optional - for offline functionality)
self.addEventListener('sync', (event) => {
  console.log('Background sync:', event.tag);
  
  if (event.tag === 'price-check') {
    event.waitUntil(
      // Handle background price checking
      console.log('Background price check triggered')
    );
  }
});
