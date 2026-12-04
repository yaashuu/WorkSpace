import { Schema, model, Model } from 'mongoose';

export interface ICounter {
  _id: string;
  seq: number;
}

const counterSchema = new Schema<ICounter>(
  {
    _id: {
      type: String,
      required: true,
    },
    seq: {
      type: Number,
      required: true,
      default: 0,
    },
  },
  {
    versionKey: false,
  }
);

export type CounterModel = Model<ICounter>;
export const Counter = model<ICounter, CounterModel>('Counter', counterSchema);
