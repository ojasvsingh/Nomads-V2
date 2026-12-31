import { createBrowserRouter, createRoutesFromElements, RouterProvider, Route, Navigate, Outlet } from 'react-router-dom'
import Navbar from './components/Navbar'
import Login from './pages/Login'
import Register from './pages/Register'
import Dashboard from './pages/Dashboard'
import ProtectedRoute from './components/ProtectedRoute'
import CreateMemory from './pages/CreateMemory'
import Memories from './pages/Memories'
import Memory from './pages/Memory'
import EditMemory from './pages/EditMemory'
import Trips from './pages/Trips'
import Trip from './pages/Trip'
import CreateTrip from './pages/CreateTrip'
import TripImport from './pages/TripImport'
import Map from './pages/Map'
import Explore from './pages/Explore'
import SharedTrip from './pages/SharedTrip'
import VerifyEmail from './pages/VerifyEmail'
import VerifyEmailBanner from './components/VerifyEmailBanner'

// Shared layout: the navbar above whichever page the route renders.
function Layout() {
  return (
    <>
      <VerifyEmailBanner />
      <Navbar />
      <Outlet />
    </>
  )
}

// A data router (rather than <BrowserRouter>) so pages can use useBlocker,
// e.g. to warn before leaving an unsaved trip import.
const router = createBrowserRouter(createRoutesFromElements(
  //render the corresponding page based on the route
  <Route element={<Layout />}>
    <Route path="/" element={<Navigate to="/dashboard" />} />
    <Route path="/login" element={<Login />} />
    {/* Public: shared trip links work logged in or out */}
    <Route path="/share/:token" element={<SharedTrip />} />
    <Route path="/register" element={<Register />} />
    {/* Public: the emailed link may be opened logged in or out */}
    <Route path="/verify-email" element={<VerifyEmail />} />
    <Route path="/dashboard" element={
      <ProtectedRoute>
        <Dashboard />
      </ProtectedRoute>
    } />
    <Route path="/memories/create" element={
      <ProtectedRoute>
        <CreateMemory />
      </ProtectedRoute>
    } />
    <Route path="/memories" element={
      <ProtectedRoute>
        <Memories />
      </ProtectedRoute>
    } />
    <Route path="/memories/:id/edit" element={
      <ProtectedRoute>
        <EditMemory />
      </ProtectedRoute>
    } />
    <Route path="/memories/:id" element={
      <ProtectedRoute>
        <Memory />
      </ProtectedRoute>
    } />
    <Route path="/trips/new" element={
      <ProtectedRoute>
        <CreateTrip />
      </ProtectedRoute>
    } />
    <Route path="/trips/import" element={
      <ProtectedRoute>
        <TripImport />
      </ProtectedRoute>
    } />
    <Route path="/trips/:id" element={
      <ProtectedRoute>
        <Trip />
      </ProtectedRoute>
    } />
    <Route path="/trips" element={
      <ProtectedRoute>
        <Trips />
      </ProtectedRoute>
    } />
    <Route path="/map" element={
      <ProtectedRoute>
        <Map />
      </ProtectedRoute>
    } />
    <Route path="/explore" element={
      <ProtectedRoute>
        <Explore />
      </ProtectedRoute>
    } />
  </Route>
))

export default function App() {
  return <RouterProvider router={router} />
}