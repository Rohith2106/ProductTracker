// VAPID Keys for Web Push Notifications
// Load from environment variables

const publicKey = process.env.VAPID_PUBLIC_KEY || 'BKM7bQWojew5gLUorVNMoz6snIeFiYBdOq1ILM0JaXeTwgm2PlRsqEQRHCwcUHzNX_fzsnDqF11ZNsATTXJcQpI';
const privateKey = process.env.VAPID_PRIVATE_KEY || '';

module.exports = {
	publicKey,
	privateKey,
};
