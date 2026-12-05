self.addEventListener('install', (event) => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
});

// 1. NHẬN THÔNG BÁO TRỰC TIẾP TỪ HỆ THỐNG (wold.html / menu.html)
self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SHOW_NOTIFICATION') {
        const { title, body, icon } = event.data.payload;
        self.registration.showNotification(title, {
            body: body,
            icon: icon || 'https://flaticon.com',
            badge: icon || 'https://flaticon.com',
            vibrate: [200, 100, 200]
        });
    }
});

// 2. DỰ PHÒNG CHO WEB PUSH TỪ SERVER (Nếu sau này bạn dùng web-push)
self.addEventListener('push', (event) => {
    if (event.data) {
        try {
            const data = event.data.json();
            event.waitUntil(
                self.registration.showNotification(data.title || 'Tin nhắn mới', {
                    body: data.body || '',
                    icon: data.icon || 'https://flaticon.com',
                    data: { url: '/' }
                })
            );
        } catch (e) { console.error(e); }
    }
});

// 3. BẤM VÀO THÔNG BÁO -> QUAY LẠI ĐÚNG 1 TAB DUY NHẤT (Không mở tab mới)
self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
            if (clientList.length > 0) {
                return clientList[0].focus(); // Focus thẳng vào tab đang mở
            }
            return self.clients.openWindow('/');
        })
    );
});
