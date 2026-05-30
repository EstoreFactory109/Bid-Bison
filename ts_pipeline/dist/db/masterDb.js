"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getMasterPool = getMasterPool;
exports.closeMasterPool = closeMasterPool;
const promise_1 = __importDefault(require("mysql2/promise"));
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
let _pool = null;
function getMasterPool() {
    if (!_pool) {
        _pool = promise_1.default.createPool({
            host: process.env.DB_HOST || '127.0.0.1',
            port: Number(process.env.DB_PORT || 3306),
            user: process.env.DB_USER || '',
            password: process.env.DB_PASSWORD || '',
            database: process.env.DB_NAME || 'esf',
            waitForConnections: true,
            connectionLimit: 5,
            connectTimeout: 30000,
        });
    }
    return _pool;
}
async function closeMasterPool() {
    if (_pool) {
        await _pool.end();
        _pool = null;
    }
}
