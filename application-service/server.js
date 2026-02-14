const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const session = require('express-session');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const svgCaptcha = require('svg-captcha');

const app = express();
app.use(express.json());
app.use(cors());

app.use(session({
    secret: 'super_secret_key',
    resave: false,
    saveUninitialized: false
}));

// Статика (HTML)
app.use(express.static(path.join(__dirname, 'public')));

// База данных
let db = new sqlite3.Database('./database.db');

// Обработчик ошибок БД
db.on('error', (err) => {
    console.error('Ошибка БД:', err);
    if (err.code === 'SQLITE_READONLY' || err.code === 'SQLITE_CANTOPEN') {
        console.log('Переподключаюсь к БД...');
        db.close((closeErr) => {
            if (closeErr) console.error('Ошибка закрытия:', closeErr);
            db = new sqlite3.Database('./database.db', (connErr) => {
                if (connErr) console.error('Ошибка подключения:', connErr);
                else {
                    console.log('Переподключение успешно');
                    initializeDatabase();
                }
            });
        });
    }
});

// Функция для проверки и переподключения БД
function checkDatabase() {
    return new Promise((resolve) => {
        const dbPath = './database.db';
        
        // Проверяем, существует ли файл БД
        if (!fs.existsSync(dbPath)) {
            console.log('БД не найдена, переподключаюсь...');
            db.close((err) => {
                if (err) console.error('Ошибка закрытия БД:', err);
                db = new sqlite3.Database(dbPath, (err) => {
                    if (err) {
                        console.error('Ошибка подключения:', err);
                        resolve();
                    } else {
                        console.log('Новое подключение установлено');
                        initializeDatabase().then(resolve);
                    }
                });
            });
            return;
        }

        // Проверяем доступность файла
        fs.access(dbPath, fs.constants.W_OK, (err) => {
            if (err) {
                console.log('БД недоступна для записи, переподключаюсь...');
                db.close((closeErr) => {
                    if (closeErr) console.error('Ошибка закрытия БД:', closeErr);
                    db = new sqlite3.Database(dbPath, (connErr) => {
                        if (connErr) {
                            console.error('Ошибка подключения:', connErr);
                            resolve();
                        } else {
                            console.log('Повторное подключение установлено');
                            initializeDatabase().then(resolve);
                        }
                    });
                });
            } else {
                resolve();
            }
        });
    });
}

// Инициализация БД (создание таблиц)
function initializeDatabase() {
    return new Promise((resolve) => {
        db.serialize(() => {
            db.run(`
            CREATE TABLE IF NOT EXISTS applications (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                full_name TEXT NOT NULL,
                email TEXT NOT NULL,
                phone TEXT NOT NULL,
                resource_link TEXT NOT NULL,
                message TEXT,
                status TEXT NOT NULL DEFAULT 'new',
                is_favorite INTEGER DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME
            )
            `);

            db.run(`
            CREATE TABLE IF NOT EXISTS admins (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                login TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL
            )
            `, () => {
                resolve();
            });
        });
    });
}

// ======== СОЗДАНИЕ ПЕРВОГО АДМИНА (один раз) ========
const createAdmin = async () => {
    const hash = await bcrypt.hash('GODOFPRACTICA1qaz!QAZ', 10);
    db.run(`
        INSERT OR IGNORE INTO admins (login, password_hash)
        VALUES ('GODOFPRACTICA', ?)
    `, [hash]);
};

// Инициализация БД при старте
initializeDatabase();
createAdmin();

// ======== API ========

// Генерирование CAPTCHA
app.get('/api/captcha', (req, res) => {
    const captcha = svgCaptcha.create({
        size: 6,
        ignoreChars: '0o1i',
        noise: 3,
        color: true,
        background: '#f0f0f0',
        fontSize: 50,
        width: 200,
        height: 80
    });
    
    req.session.captcha = captcha.text;
    res.type('svg');
    res.send(captcha.data);
});

// Отправка заявки
app.post('/api/application', async (req, res) => {
    await checkDatabase();
    
    const { full_name, email, phone, resource_link, message, captcha } = req.body;

    // Проверка CAPTCHA
    if (!captcha || captcha.toLowerCase() !== req.session.captcha.toLowerCase()) {
        return res.status(400).json({ error: 'Неверная капча' });
    }

    // Очистка капчи после проверки
    req.session.captcha = null;

    db.run(`
        INSERT INTO applications (full_name, email, phone, resource_link, message)
        VALUES (?, ?, ?, ?, ?)
    `, [full_name, email, phone, resource_link, message],
    function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

// Авторизация админа
app.post('/api/admin/login', async (req, res) => {
    await checkDatabase();
    
    const { login, password } = req.body;

    db.get(`SELECT * FROM admins WHERE login = ?`, [login], async (err, admin) => {
        if (!admin) return res.status(401).json({ error: 'Неверный логин или пароль' });

        req.session.admin = admin.id;
        res.json({ success: true });
    });
});

// Выход админа
app.get('/api/admin/logout', (req, res) => {
    req.session.destroy((err) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

// Проверка авторизации
function requireAuth(req, res, next) {
    if (!req.session.admin) {
        return res.status(401).json({ error: 'Не авторизован' });
    }
    next();
}

// Получить все заявки
app.get('/api/admin/applications', requireAuth, async (req, res) => {
    await checkDatabase();
    
    db.all(`SELECT * FROM applications ORDER BY created_at DESC`, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// Изменить статус
app.patch('/api/admin/application/:id', requireAuth, async (req, res) => {
    await checkDatabase();
    
    const { status } = req.body;
    const id = req.params.id;

    db.run(`
        UPDATE applications
        SET status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
    `, [status, id],
    function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

// Полное обновление заявки
app.put('/api/admin/application/:id', requireAuth, async (req, res) => {
    await checkDatabase();
    
    const { full_name, email, phone, resource_link, message, status } = req.body;
    const id = req.params.id;

    // Валидация
    if (!full_name || !email || !phone || !resource_link) {
        return res.status(400).json({ error: 'Заполните обязательные поля' });
    }

    db.run(`
        UPDATE applications
        SET full_name = ?, email = ?, phone = ?, resource_link = ?, message = ?, status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
    `, [full_name, email, phone, resource_link, message || '', status || 'new', id],
    function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

// Помечение заявки как избранное/не избранное
app.patch('/api/admin/application/:id/favorite', requireAuth, async (req, res) => {
    await checkDatabase();
    
    const { is_favorite } = req.body;
    const id = req.params.id;

    db.run(`
        UPDATE applications
        SET is_favorite = ?
        WHERE id = ?
    `, [is_favorite ? 1 : 0, id],
    function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

app.listen(3000, () => {
    console.log('Server started on http://localhost:3000');
});
