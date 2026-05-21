const express = require('express');
const cors = require('cors');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
require('dotenv').config();

const app = express();
const port = process.env.PORT || 5000;

app.use(cors({
    origin: [
        'http://localhost:5173',
        'https://study-nooks.vercel.app'
    ],
    credentials: true
}));
app.use(express.json());
app.use(cookieParser());

const uri = process.env.MONGO_DB;

const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    }
});

const verifyToken = (req, res, next) => {
    const token = req.cookies?.token;
    if (!token) {
        return res.status(401).send({ message: 'Unauthorized access' });
    }
    jwt.verify(token, process.env.JWT_SECRET, (err, decoded) => {
        if (err) {
            return res.status(401).send({ message: 'Unauthorized access' });
        }
        req.user = decoded;
        next();
    });
};

async function run() {
    try {
        const db = client.db("studyNookDB");
        const roomsCollection = db.collection("rooms");
        const bookingsCollection = db.collection("bookings");
        const usersCollection = db.collection("users");

        app.post('/jwt', async (req, res) => {
            const user = req.body;
            const token = jwt.sign(user, process.env.JWT_SECRET, { expiresIn: '1d' });
            res.cookie('token', token, {
                httpOnly: true,
                secure: process.env.NODE_ENV === 'production',
                sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
            }).send({ success: true });
        });

        app.post('/logout', async (req, res) => {
            res.clearCookie('token', {
                maxAge: 0,
                secure: process.env.NODE_ENV === 'production',
                sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
            }).send({ success: true });
        });

        app.post('/users', async (req, res) => {
            const user = req.body;
            const query = { email: user.email };
            const existingUser = await usersCollection.findOne(query);
            if (existingUser) {
                return res.send({ message: 'User already exists', insertedId: null });
            }
            const result = await usersCollection.insertOne({ ...user, bookings: [] });
            res.send(result);
        });

        app.get('/rooms', async (req, res) => {
            const { search, amenities, limit } = req.query;
            let query = {};
            if (search) {
                query.name = { $regex: search, $options: 'i' };
            }
            if (amenities) {
                query.amenities = { $in: amenities.split(',') };
            }
            let cursor = roomsCollection.find(query).sort({ _id: -1 });
            if (limit) {
                cursor = cursor.limit(parseInt(limit));
            }
            const result = await cursor.toArray();
            res.send(result);
        });

        app.get('/rooms/:id', async (req, res) => {
            const id = req.params.id;
            const query = { _id: new ObjectId(id) };
            const result = await roomsCollection.findOne(query);
            res.send(result);
        });

        app.post('/rooms', verifyToken, async (req, res) => {
            const room = req.body;
            room.bookingCount = 0;
            const result = await roomsCollection.insertOne(room);
            res.send(result);
        });

        app.put('/rooms/:id', verifyToken, async (req, res) => {
            const id = req.params.id;
            const roomUpdate = req.body;
            const query = { _id: new ObjectId(id) };
            const room = await roomsCollection.findOne(query);
            
            if (room.ownerEmail !== req.user.email) {
                return res.status(403).send({ message: 'Forbidden access' });
            }
            
            const updateDoc = {
                $set: {
                    name: roomUpdate.name,
                    description: roomUpdate.description,
                    image: roomUpdate.image,
                    floor: roomUpdate.floor,
                    capacity: roomUpdate.capacity,
                    hourlyRate: roomUpdate.hourlyRate,
                    amenities: roomUpdate.amenities
                }
            };
            const result = await roomsCollection.updateOne(query, updateDoc);
            res.send(result);
        });

        app.delete('/rooms/:id', verifyToken, async (req, res) => {
            const id = req.params.id;
            const query = { _id: new ObjectId(id) };
            const room = await roomsCollection.findOne(query);
            
            if (room.ownerEmail !== req.user.email) {
                return res.status(403).send({ message: 'Forbidden access' });
            }

            await usersCollection.updateMany(
                { bookings: id },
                { $pull: { bookings: id } }
            );
            await bookingsCollection.deleteMany({ roomId: id });
            
            const result = await roomsCollection.deleteOne(query);
            res.send(result);
        });

        app.post('/bookings', verifyToken, async (req, res) => {
            const booking = req.body;
            const { roomId, date, startHour, endHour } = booking;
            
            const query = {
                roomId: roomId,
                date: date,
                status: 'confirmed',
                $or: [
                    { $and: [{ startHour: { $lt: endHour } }, { endHour: { $gt: startHour } }] }
                ]
            };
            
            const existingBooking = await bookingsCollection.findOne(query);
            if (existingBooking) {
                return res.status(400).send({ message: 'Time slot is already booked.' });
            }

            booking.status = 'confirmed';
            const result = await bookingsCollection.insertOne(booking);
            
            await usersCollection.updateOne(
                { email: req.user.email },
                { $push: { bookings: result.insertedId.toString() } }
            );

            await roomsCollection.updateOne(
                { _id: new ObjectId(roomId) },
                { $inc: { bookingCount: 1 } }
            );

            res.send(result);
        });

        app.get('/bookings', verifyToken, async (req, res) => {
            const email = req.query.email;
            if (req.user.email !== email) {
                return res.status(403).send({ message: 'Forbidden access' });
            }
            const query = { userEmail: email };
            const result = await bookingsCollection.find(query).toArray();
            res.send(result);
        });

        app.patch('/bookings/:id/cancel', verifyToken, async (req, res) => {
            const id = req.params.id;
            const query = { _id: new ObjectId(id) };
            const booking = await bookingsCollection.findOne(query);
            
            if (booking.userEmail !== req.user.email) {
                return res.status(403).send({ message: 'Forbidden access' });
            }

            const updateDoc = {
                $set: { status: 'cancelled' }
            };
            const result = await bookingsCollection.updateOne(query, updateDoc);

            await usersCollection.updateOne(
                { email: req.user.email },
                { $pull: { bookings: id } }
            );

            res.send(result);
        });

    } finally {
    }
}
run().catch(console.dir);

app.get('/', (req, res) => {
    res.send('StudyNook API is running');
});

app.listen(port, () => {
    console.log(`Server is running on port: ${port}`);
});