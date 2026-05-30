"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.connectUserDb = connectUserDb;
const promise_1 = __importDefault(require("mysql2/promise"));
async function connectUserDb(host, user, password, database) {
    return promise_1.default.createConnection({
        host,
        user,
        password,
        database,
        port: 3306,
        connectTimeout: 30000,
        multipleStatements: false,
    });
}
