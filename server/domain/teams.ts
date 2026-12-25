export interface Team {
  key: 'A' | 'B';
  name: string;
  short: string;
  /** Batting order (11 players). */
  players: string[];
  /** Bowling attack (5 bowlers). */
  bowlers: string[];
}

export const TEAM_A: Team = {
  key: 'A',
  name: 'Mumbai Mavericks',
  short: 'MUM',
  players: [
    'Arjun Sharma',
    'Rohan Verma',
    'Kabir Singh',
    'Aditya Rao',
    'Vikram Patel',
    'Ishaan Joshi',
    'Dev Malhotra',
    'Karan Mehta',
    'Yash Thakur',
    'Rahul Nair',
    'Sameer Khan',
  ],
  // Bowlers used when Mumbai Mavericks are bowling (innings 2).
  bowlers: ['Ravi Deshmukh', 'Aakash Pillai', 'Suresh Iyer', 'Manav Kapoor', 'Farhan Sheikh'],
};

export const TEAM_B: Team = {
  key: 'B',
  name: 'Chennai Chargers',
  short: 'CHE',
  players: [
    'Vihaan Reddy',
    'Karthik Menon',
    'Nikhil Raj',
    'Pranav Das',
    'Harish Kumar',
    'Ajay Varma',
    'Rakesh Pillai',
    'Surya Prakash',
    'Dinesh Rao',
    'Manoj Nair',
    'Ashwin Joseph',
  ],
  // Bowlers used when Chennai Chargers are bowling (innings 1).
  bowlers: ['Imran Qureshi', 'Sandeep Yadav', 'Lakshan Fernando', 'Harsh Vardhan', 'Tejas Kulkarni'],
};

/** Innings 1: Mumbai Mavericks bat. Innings 2: Chennai Chargers chase. */
export function battingTeamFor(innings: 1 | 2): Team {
  return innings === 1 ? TEAM_A : TEAM_B;
}

export function bowlingTeamFor(innings: 1 | 2): Team {
  return innings === 1 ? TEAM_B : TEAM_A;
}
