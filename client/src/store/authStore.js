import { create } from 'zustand'


//global store that hols user info and the jwt token recieved after login
const useAuthStore = create((set) => ({
    user: null,
    token: localStorage.getItem('token') || null,

    setAuth: (user,token) => {
        localStorage.setItem('token',token)
        set({user, token})
    },

    // Updates the user (e.g. after confirming their email) without touching the token.
    setUser: (user) => set({ user }),

    logout: () => {
        localStorage.removeItem('token')
        set({user:null, token:null})
    }
}))

export default useAuthStore